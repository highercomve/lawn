#!/usr/bin/env python3
"""A pretend cutroom for developing and testing the desktop app offline.

It speaks the parts of cutroom the app uses: the device sign-in endpoints
(/http/desktop/...), the Convex HTTP API (/api/query|mutation|action) for teams,
projects, the project drive, comments and uploads, and storage (PUT and GET
URLs that point back at this server). It keeps everything in memory.

    python3 tools/mock-cutroom.py [--port 3399]
    zig build -Dnative_ui -Dcutroom_url=http://127.0.0.1:3399 -p zig-out-mock
    zig-out-mock/bin/cutroom

The app only accepts plain http for localhost, so this can't be used by mistake
against anything else. It is a test double, not a copy of cutroom's rules: the
real checks live in convex/*.ts.

Environment:
  MOCK_PART_BYTES   part size for multipart cut uploads (default 1048576)
  MOCK_SINGLE_MAX   largest cut sent as one PUT (default 2097152)
  MOCK_TOKEN_TTL    seconds an access token lasts (default 3600; try 90 to watch renewals)
  MOCK_NEW_NOTE_AFTER  seconds until a new inbox note shows up (default 25)
  MOCK_SLOW_MS      milliseconds to pause per 64 KiB of upload or download (default 0)
  MOCK_VIDEO        an MP4 the review video plays (default: none; the player then shows an error)
  MOCK_HLS_DIR      a folder holding playback.m3u8 and its segments, served under /hls/
  MOCK_ASSETS       more files for the drive's top level, separated by the OS path separator
"""

import argparse
import json
import os
import re
import secrets
import struct
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PART_BYTES = int(os.environ.get("MOCK_PART_BYTES", 1024 * 1024))
SINGLE_MAX = int(os.environ.get("MOCK_SINGLE_MAX", 2 * 1024 * 1024))
TOKEN_TTL = int(os.environ.get("MOCK_TOKEN_TTL", 3600))
NEW_NOTE_AFTER = float(os.environ.get("MOCK_NEW_NOTE_AFTER", 25))
SLOW_MS = float(os.environ.get("MOCK_SLOW_MS", 0))  # pause per 64 KiB of storage traffic, to watch progress
MOCK_VIDEO = os.environ.get("MOCK_VIDEO", "")
MOCK_HLS_DIR = os.environ.get("MOCK_HLS_DIR", "")

TYPES = {
    "mp4": ("video", "video/mp4"), "mov": ("video", "video/quicktime"), "mkv": ("video", "video/x-matroska"),
    "mp3": ("audio", "audio/mpeg"), "wav": ("audio", "audio/wav"),
    "png": ("image", "image/png"), "jpg": ("image", "image/jpeg"), "heic": ("image", "image/heic"),
    "pdf": ("pdf", "application/pdf"), "txt": ("text", "text/plain; charset=utf-8"), "srt": ("text", "text/plain; charset=utf-8"),
}


def asset_type(filename):
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return TYPES.get(ext, ("other", "application/octet-stream"))


def tiny_png(w=320, h=180):
    """A green-on-cream test card, so the preview has something to draw."""
    rows = b""
    for y in range(h):
        row = b"\x00"
        for x in range(w):
            on = (x // 20 + y // 20) % 2 == 0
            row += bytes((45, 90, 45) if on else (240, 240, 232))
        rows += row
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")

lock = threading.RLock()
started = time.time()
base = {"url": ""}

USER = {"name": "Ana Rivera", "email": "ana@example.com"}
TEAMS = [
    {"_id": "team1", "name": "Acme Studio", "slug": "acme", "role": "owner"},
    {"_id": "team2", "name": "Quiet Team", "slug": "quiet", "role": "member"},
]
PROJECTS = {
    "proj1": {"_id": "proj1", "teamId": "team1", "name": "Spring campaign", "parentId": None, "role": "owner"},
    "proj1a": {"_id": "proj1a", "teamId": "team1", "name": "Teasers", "parentId": "proj1", "role": "owner"},
    "proj2": {"_id": "proj2", "teamId": "team1", "name": "Brand film (view only)", "parentId": None, "role": "viewer"},
}
FOLDERS = {}  # id -> {_id, projectId, parentId, name, _creationTime}
FILES = {}  # id -> {_id, projectId, folderId, filename, size, data, _creationTime}
VIDEOS = {}  # id -> dict
PARTS = {}  # (videoId, n) -> bytes
SESSIONS = {}  # refresh token -> True
LINKS = {}  # device code -> {polls}
NOTES = []
REVIEW = {}  # review videos: id -> row as videos:get answers it
COMMENTS = []  # comments on review videos
PREVIEWS = {}  # assetId -> how many times a playable copy was asked for
counter = [100]


def now_ms():
    return time.time() * 1000 + 0.123


def new_id(prefix):
    counter[0] += 1
    return f"{prefix}{counter[0]}"


def seed():
    t = now_ms() - 3 * 3600 * 1000
    for i, (text, who, tc, guest) in enumerate(
        [
            ("The logo bounces too much at the start. Can we calm it down?", "Marta (client)", 12.4, True),
            ("Love this shot. Hold it two more seconds before the cut.", "Joe Park", 83.0, False),
            ("Music is too loud under the voiceover here.\nCould you duck it by 3 dB?", "Marta (client)", 154.9, True),
        ]
    ):
        NOTES.append(
            {
                "commentId": f"c{i + 1}",
                "videoId": "v1",
                "videoTitle": "Spring spot v3",
                "projectId": "proj1",
                "projectName": "Spring campaign",
                "teamName": "Acme Studio",
                "teamSlug": "acme",
                "authorName": who,
                "isGuest": guest,
                "text": text,
                "timestampSeconds": tc,
                "createdAt": t + i * 40 * 60 * 1000 + 0.5,
                "webPath": f"/dashboard/acme/proj1/v1?t={int(tc)}",
            }
        )
    folder("proj1", None, "Footage")
    folder("proj1", None, "Stills")
    sub = folder("proj1", folder_id_of("proj1", "Footage"), "Day 1")
    put_file("proj1", None, "brief.pdf", b"%PDF-1.4 pretend brief\n" * 50)
    put_file("proj1", folder_id_of("proj1", "Footage"), "notes.txt", b"shoot notes\n" * 20)
    put_file("proj1", sub, "A001.mov", os.urandom(300_000))
    put_file("proj1", sub, "A002.mov", os.urandom(700_000))
    put_file("proj1", folder_id_of("proj1", "Stills"), "test card.png", tiny_png())
    put_file("proj1", folder_id_of("proj1", "Stills"), "IMG_0042.heic", os.urandom(50_000))
    if MOCK_VIDEO and os.path.isfile(MOCK_VIDEO):
        with open(MOCK_VIDEO, "rb") as fh:
            put_file("proj1", None, "rough cut.mp4", fh.read())
    for extra in filter(None, os.environ.get("MOCK_ASSETS", "").split(os.pathsep)):
        with open(extra, "rb") as fh:
            put_file("proj1", None, os.path.basename(extra), fh.read())
    put_file("proj1", None, "subtitles.srt", "1\n00:00:01,000 --> 00:00:03,000\nHola, ¿qué tal?\n\n".encode() * 40)
    for vid, title, version, status, workflow in [
        ("v1", "Spring spot v3", 3, "ready", "review"),
        ("v2", "Teaser 15s", 1, "ready", "rework"),
        ("v3", "Behind the scenes", 1, "processing", "review"),
    ]:
        REVIEW[vid] = {
            "_id": vid, "_creationTime": t + 1000, "projectId": "proj1", "title": title,
            "status": status, "workflowStatus": workflow, "versionNumber": version,
            "uploaderName": "Ana Rivera", "duration": 215.0, "role": "owner", "isLatestVersion": True,
        }
    for n in NOTES:
        COMMENTS.append({
            "_id": n["commentId"], "_creationTime": n["createdAt"], "videoId": "v1", "userName": n["authorName"],
            "text": n["text"], "timestampSeconds": n["timestampSeconds"], "resolved": False, "parentId": None,
        })
    COMMENTS.append({
        "_id": "c4", "_creationTime": t + 4000, "videoId": "v1", "userName": "Ana Rivera",
        "text": "On it, new version tonight.", "timestampSeconds": 12.4, "resolved": False, "parentId": "c1",
    })


def folder(project, parent, name):
    fid = new_id("f")
    FOLDERS[fid] = {"_id": fid, "projectId": project, "parentId": parent, "name": name, "_creationTime": now_ms()}
    return fid


def folder_id_of(project, name):
    for f in FOLDERS.values():
        if f["projectId"] == project and f["name"] == name:
            return f["_id"]


def put_file(project, folder_id, name, data, ready=True):
    fid = new_id("a")
    FILES[fid] = {
        "_id": fid,
        "projectId": project,
        "folderId": folder_id,
        "filename": name,
        "size": len(data),
        "data": data,
        "ready": ready,
        "_creationTime": now_ms(),
    }
    return fid


def maybe_new_note():
    """One more note shows up a little after start, to watch polling and the notification."""
    with lock:
        if time.time() - started >= NEW_NOTE_AFTER and not any(n["commentId"] == "c9" for n in NOTES):
            NOTES.append(
                {
                    "commentId": "c9",
                    "videoId": "v1",
                    "videoTitle": "Spring spot v3",
                    "projectId": "proj1",
                    "projectName": "Spring campaign",
                    "teamName": "Acme Studio",
                    "teamSlug": "acme",
                    "authorName": "Joe Park",
                    "isGuest": False,
                    "text": "Fresh note: the end card needs the new URL.",
                    "timestampSeconds": 201.0,
                    "createdAt": now_ms(),
                    "webPath": "/dashboard/acme/proj1/v1?t=201",
                }
            )


def project_row(p):
    kids = [q for q in PROJECTS.values() if q["parentId"] == p["_id"]]
    return {**p, "videoCount": 3, "subfolderCount": len(kids), "lastUploadedAt": now_ms()}


def children_of(folder_id, project):
    return [f for f in FOLDERS.values() if f["projectId"] == project and f["parentId"] == folder_id]


def folder_path(fid):
    out = []
    while fid:
        f = FOLDERS[fid]
        out.insert(0, {"_id": f["_id"], "name": f["name"]})
        fid = f["parentId"]
    return out


def manifest(project, folder_id):
    folders, files = [], []
    queue = [(folder_id, "")]
    while queue:
        fid, prefix = queue.pop(0)
        for a in sorted(FILES.values(), key=lambda a: a["filename"]):
            if a["projectId"] == project and a["folderId"] == fid and a["ready"]:
                files.append({"assetId": a["_id"], "path": prefix + a["filename"], "size": a["size"]})
        for c in sorted(children_of(fid, project), key=lambda c: c["name"]):
            folders.append(prefix + c["name"])
            queue.append((c["_id"], prefix + c["name"] + "/"))
    name = FOLDERS[folder_id]["name"] if folder_id else PROJECTS[project]["name"] + " assets"
    return {"name": name, "folders": folders, "files": files, "totalBytes": sum(f["size"] for f in files)}


class Fail(Exception):
    def __init__(self, message):
        self.message = message


def call(kind, path, args):
    with lock:
        return dispatch(kind, path, args)


def dispatch(kind, path, args):
    if path == "teams:listWithProjects":
        return [
            {**t, "projects": [project_row(p) for p in PROJECTS.values() if p["teamId"] == t["_id"] and not p["parentId"]]}
            for t in TEAMS
        ]
    if path == "teams:list":
        return TEAMS
    if path == "projects:listChildren":
        return [project_row(p) for p in PROJECTS.values() if p["parentId"] == args["projectId"]]
    if path == "projects:get":
        return PROJECTS[args["projectId"]]
    if path == "projects:breadcrumb":
        out, p = [], PROJECTS[args["projectId"]]
        while p:
            out.insert(0, {"_id": p["_id"], "name": p["name"]})
            p = PROJECTS.get(p["parentId"]) if p["parentId"] else None
        return out
    if path == "projectAssets:getFolder":
        fid = args.get("folderId")
        if fid and fid not in FOLDERS:
            return None
        return {
            "path": folder_path(fid) if fid else [],
            "folders": [{"_id": f["_id"], "_creationTime": f["_creationTime"], "name": f["name"]} for f in children_of(fid, args["projectId"])],
        }
    if path == "projectAssets:list":
        files = sorted(
            (a for a in FILES.values() if a["projectId"] == args["projectId"] and a["folderId"] == args.get("folderId") and a["ready"]),
            key=lambda a: a["filename"],
        )
        n = args["paginationOpts"]["numItems"]
        start = int(args["paginationOpts"].get("cursor") or 0)
        page = files[start : start + n]
        return {
            "page": [{k: a[k] for k in ("_id", "_creationTime", "filename", "size")} for a in page],
            "isDone": start + n >= len(files),
            "continueCursor": str(start + n),
        }
    if path == "projectAssets:createFolder":
        if PROJECTS[args["projectId"]]["role"] == "viewer":
            raise Fail("You need member access to do that.")
        name = args["name"].strip()
        if any(f["name"].lower() == name.lower() for f in children_of(args.get("parentId"), args["projectId"])):
            raise Fail(f'A folder named "{name}" already exists here.')
        return folder(args["projectId"], args.get("parentId"), name)
    if path == "projectAssets:ensureFolderPath":
        cur = args.get("parentId")
        for seg in args["path"]:
            hit = next((f for f in children_of(cur, args["projectId"]) if f["name"].lower() == seg.lower()), None)
            cur = hit["_id"] if hit else folder(args["projectId"], cur, seg)
        return cur
    if path == "projectAssets:folderManifest":
        return manifest(args["projectId"], args.get("folderId"))
    if path == "projectAssetActions:begin":
        if args["size"] <= 0:
            raise Fail("Asset files must be between 1 byte and 5 GiB.")
        aid = put_file(args["projectId"], args.get("folderId"), args["filename"], b"", ready=False)
        FILES[aid]["size"] = args["size"]
        return {"assetId": aid, "url": f"{base['url']}/storage/put/{aid}"}
    if path == "projectAssetActions:finish":
        a = FILES[args["assetId"]]
        if len(a["data"]) != a["size"]:
            raise Fail("Uploaded asset size does not match.")
        a["ready"] = True
        return None
    if path == "projectAssetActions:download":
        a = FILES[args["assetId"]]
        return {"url": f"{base['url']}/storage/get/{a['_id']}", "filename": a["filename"]}
    if path == "projectAssetActions:downloadUrls":
        return [
            {"assetId": i, "url": f"{base['url']}/storage/get/{i}", "filename": FILES[i]["filename"]} for i in args["assetIds"]
        ]
    if path == "projects:create":
        team = next((t for t in TEAMS if t["_id"] == args["teamId"]), None)
        if not team or team["role"] == "viewer":
            raise Fail("You need member access to do that.")
        if team["_id"] == "team2":
            raise Fail("An active Basic or Pro subscription is required.")
        pid = new_id("proj")
        PROJECTS[pid] = {"_id": pid, "teamId": args["teamId"], "name": args["name"].strip(), "parentId": args.get("parentId"), "role": team["role"]}
        return pid
    if path == "projects:update":
        p = PROJECTS[args["projectId"]]
        if p["role"] == "viewer":
            raise Fail("You need member access to do that.")
        if "name" in args:
            p["name"] = args["name"].strip()
        return None
    if path == "projects:remove":
        p = PROJECTS[args["projectId"]]
        if p["role"] not in ("owner", "admin"):
            raise Fail("You need admin access to do that.")
        gone = {p["_id"]}
        changed = True
        while changed:
            changed = False
            for q in list(PROJECTS.values()):
                if q["parentId"] in gone and q["_id"] not in gone:
                    gone.add(q["_id"])
                    changed = True
        for g in gone:
            PROJECTS.pop(g, None)
        return None
    if path == "videos:list":
        rows = sorted((v for v in REVIEW.values() if v["projectId"] == args["projectId"]), key=lambda v: -v["_creationTime"])
        return {
            "page": [{**v, "commentCount": sum(1 for c in COMMENTS if c["videoId"] == v["_id"]), "commentCountIsCapped": False} for v in rows],
            "isDone": True,
            "continueCursor": "end",
        }
    if path == "videos:get":
        if args["videoId"] not in REVIEW:
            raise Fail("Video not found")
        return REVIEW[args["videoId"]]
    if path == "videos:listVersions":
        v = REVIEW[args["videoId"]]
        return [{"_id": v["_id"], "projectId": v["projectId"], "title": v["title"], "status": v["status"], "versionNumber": v["versionNumber"], "isLatestVersion": True, "createdAt": v["_creationTime"]}]
    if path == "videos:updateWorkflowStatus":
        REVIEW[args["videoId"]]["workflowStatus"] = args["workflowStatus"]
        return None
    if path == "comments:getThreaded":
        mine = [c for c in COMMENTS if c["videoId"] == args["videoId"]]
        top = sorted((c for c in mine if not c["parentId"]), key=lambda c: c["timestampSeconds"])
        return [{**c, "replies": sorted((r for r in mine if r["parentId"] == c["_id"]), key=lambda r: r["_creationTime"])} for c in top]
    if path == "comments:remove":
        before = len(COMMENTS)
        COMMENTS[:] = [c for c in COMMENTS if c["_id"] != args["commentId"] and c["parentId"] != args["commentId"]]
        if len(COMMENTS) == before:
            raise Fail("Comment not found")
        return None
    if path == "projectAssetActions:previewUrl":
        a = FILES[args["assetId"]]
        kind, ctype = asset_type(a["filename"])
        return {"url": f"{base['url']}/storage/get/{a['_id']}", "filename": a["filename"], "kind": kind, "contentType": ctype}
    if path == "projectAssetActions:requestPreview":
        if not MOCK_HLS_DIR:
            return {"status": "failed"}
        seen = PREVIEWS.setdefault(args["assetId"], 0)
        PREVIEWS[args["assetId"]] = seen + 1
        if seen < 1:
            return {"status": "preparing"}
        return {"status": "ready", "url": f"{base['url']}/hls/playback.m3u8", "posterUrl": ""}
    if path == "videoActions:getOriginalPlaybackUrl":
        return {"url": f"{base['url']}/media/original.mp4", "contentType": "video/mp4"}
    if path == "videoActions:getPlaybackSession":
        if REVIEW[args["videoId"]]["status"] != "ready":
            raise Fail("Video not found or not ready")
        url = f"{base['url']}/hls/playback.m3u8" if MOCK_HLS_DIR else f"{base['url']}/media/original.mp4"
        return {"url": url, "posterUrl": ""}
    if path == "comments:inbox":
        maybe_new_note()
        since = args.get("since") or 0
        items = sorted((n for n in NOTES if n["createdAt"] > since), key=lambda n: -n["createdAt"])
        return items[: min(max(int(args.get("limit", 50)), 1), 100)]
    if path == "comments:inboxSince":
        maybe_new_note()
        newer = sorted((n for n in NOTES if n["createdAt"] > args["since"]), key=lambda n: n["createdAt"])
        page = newer[: min(max(int(args.get("limit", 50)), 1), 100)]
        return {"items": page, "next": page[-1]["createdAt"] if page else args["since"], "hasMore": len(newer) > len(page)}
    if path == "comments:toggleResolved":
        before = len(NOTES)
        NOTES[:] = [n for n in NOTES if n["commentId"] != args["commentId"]]
        hit = next((c for c in COMMENTS if c["_id"] == args["commentId"]), None)
        if hit:
            hit["resolved"] = not hit["resolved"]
        if len(NOTES) == before and not hit:
            raise Fail("Comment not found")
        return None
    if path == "comments:create":
        if not args["text"].strip():
            raise Fail("Comment is empty")
        cid = new_id("c")
        if args["videoId"] in REVIEW:
            COMMENTS.append({
                "_id": cid, "_creationTime": now_ms(), "videoId": args["videoId"], "userName": USER["name"],
                "text": args["text"], "timestampSeconds": args["timestampSeconds"], "resolved": False, "parentId": args.get("parentId"),
            })
        return cid
    if path == "videos:create":
        vid = new_id("v")
        VIDEOS[vid] = {"size": args["fileSize"], "multipart": args["fileSize"] > SINGLE_MAX, "etags": {}}
        return vid
    if path == "videoActions:initiateVideoUpload":
        v = VIDEOS[args["videoId"]]
        if v["multipart"]:
            count = -(-args["fileSize"] // PART_BYTES)
            have = [{"partNumber": n, "etag": f'"{e}"'} for n, e in sorted(v["etags"].items())]
            return {"strategy": "multipart", "key": "k", "uploadId": "u", "partSizeBytes": PART_BYTES, "partCount": count, "uploadedParts": have}
        return {"strategy": "single", "key": "k", "url": f"{base['url']}/storage/video/{args['videoId']}"}
    if path == "videoActions:signUploadParts":
        return {"parts": [{"partNumber": n, "url": f"{base['url']}/storage/part/{args['videoId']}/{n}"} for n in args["partNumbers"]]}
    if path == "videoActions:completeMultipartUpload":
        v = VIDEOS[args["videoId"]]
        if len(args["parts"]) != -(-v["size"] // PART_BYTES):
            raise Fail("Multipart upload is missing one or more parts.")
        return {"success": True}
    if path == "videoActions:markUploadComplete":
        return {"success": True}
    if path == "videoActions:abortVideoUpload":
        return {"success": True}
    raise Fail(f"unknown function {path}")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet: never print tokens or bodies
        pass

    def send_json(self, status, body, extra=None):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not SLOW_MS or n < 65536:
            return self.rfile.read(n) if n else b""
        out = b""
        while len(out) < n:
            out += self.rfile.read(min(65536, n - len(out)))
            time.sleep(SLOW_MS / 1000)
        return out

    def send_bytes(self, data, ctype):
        """The whole body, or the part a Range header asks for (206)."""
        status, start, end = 200, 0, len(data)
        m = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range", ""))
        if m and data:
            if m.group(1):
                start = int(m.group(1))
                end = min(len(data), int(m.group(2)) + 1) if m.group(2) else len(data)
            else:
                start = max(0, len(data) - int(m.group(2) or 0))
            status = 206
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end - 1}/{len(data)}")
        self.send_header("Content-Length", str(end - start))
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            self.wfile.write(data[start:end])
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/media/original.mp4":
            if not (MOCK_VIDEO and os.path.isfile(MOCK_VIDEO)):
                return self.send_json(404, {"error": "set MOCK_VIDEO to an MP4"})
            with open(MOCK_VIDEO, "rb") as fh:
                return self.send_bytes(fh.read(), "video/mp4")
        if url.path.startswith("/hls/") and MOCK_HLS_DIR:
            name = os.path.basename(url.path)
            full = os.path.join(MOCK_HLS_DIR, name)
            if not os.path.isfile(full):
                return self.send_json(404, {"error": "no such segment"})
            ctype = "application/vnd.apple.mpegurl" if name.endswith(".m3u8") else "video/mp2t"
            with open(full, "rb") as fh:
                return self.send_bytes(fh.read(), ctype)
        if url.path.startswith("/storage/get/"):
            with lock:
                a = FILES.get(url.path.rsplit("/", 1)[1])
            if not a:
                return self.send_json(404, {"error": "no such file"})
            if self.headers.get("Range"):
                return self.send_bytes(a["data"], asset_type(a["filename"])[1])
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(a["data"])))
            self.end_headers()
            data = a["data"]
            for i in range(0, len(data), 65536):
                self.wfile.write(data[i : i + 65536])
                if SLOW_MS:
                    time.sleep(SLOW_MS / 1000)
            return
        self.send_json(404, {"error": "not found"})

    def do_PUT(self):
        url = urlparse(self.path)
        data = self.read_body()
        parts = url.path.strip("/").split("/")
        if parts[:2] == ["storage", "put"]:
            with lock:
                FILES[parts[2]]["data"] = data
            self.send_response(200)
            self.send_header("ETag", '"' + secrets.token_hex(8) + '"')
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if parts[:2] == ["storage", "part"]:
            etag = secrets.token_hex(8)
            with lock:
                VIDEOS[parts[2]]["etags"][int(parts[3])] = etag
            self.send_response(200)
            self.send_header("ETag", f'"{etag}"')
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if parts[:2] == ["storage", "video"]:
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        url = urlparse(self.path)
        raw = self.read_body()
        try:
            body = json.loads(raw or b"{}")
        except ValueError:
            return self.send_json(400, {"error": "bad json"})
        p = url.path
        if p == "/http/desktop/link/start":
            code = secrets.token_urlsafe(24)
            LINKS[code] = {"polls": 0}
            return self.send_json(200, {"deviceCode": code, "userCode": "MOCK-2345", "verificationUrl": f"{base['url']}/desktop/link?code=MOCK-2345", "expiresIn": 600, "interval": 3})
        if p == "/http/desktop/link/poll":
            link = LINKS.get(body.get("deviceCode"))
            if not link:
                return self.send_json(400, {"status": "invalid"})
            link["polls"] += 1
            if link["polls"] < 3:
                return self.send_json(202, {"status": "pending"})
            LINKS.pop(body["deviceCode"])
            token = secrets.token_urlsafe(32)
            SESSIONS[token] = True
            return self.send_json(200, {"status": "approved", "refreshToken": token, "user": USER})
        if p == "/http/desktop/token":
            if body.get("refreshToken") not in SESSIONS:
                return self.send_json(401, {"error": "Signed out. Sign in again."})
            return self.send_json(200, {"accessToken": "mock.jwt." + secrets.token_hex(8), "expiresIn": TOKEN_TTL, "user": USER})
        if p == "/http/desktop/logout":
            SESSIONS.pop(body.get("refreshToken"), None)
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if p in ("/api/query", "/api/mutation", "/api/action"):
            auth = self.headers.get("Authorization", "")
            if not auth.startswith("Bearer mock.jwt."):
                return self.send_json(401, {"code": "BadAuthToken", "message": "Could not verify token"})
            try:
                value = call(p.rsplit("/", 1)[1], body["path"], body.get("args") or {})
            except Fail as e:
                return self.send_json(200, {"status": "error", "errorMessage": "Uncaught ConvexError: " + e.message, "errorData": e.message})
            except KeyError as e:
                return self.send_json(200, {"status": "error", "errorMessage": f"Uncaught Error: bad arguments ({e})"})
            return self.send_json(200, {"status": "success", "value": value})
        self.send_json(404, {"error": "not found"})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=3399)
    args = ap.parse_args()
    base["url"] = f"http://127.0.0.1:{args.port}"
    seed()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"mock cutroom on {base['url']}  (one new note arrives after {NEW_NOTE_AFTER:.0f} s)", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
