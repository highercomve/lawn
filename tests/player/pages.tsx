// Mounts a real page with a made-up backend: see stubs/fake.ts.
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { ThemeProvider } from "@/components/theme/ThemeToggle";
import { UploadProgress } from "@/components/upload/UploadProgress";
import { CommandPaletteProvider } from "@/lib/commandPalette";
import { DashboardUploadProvider } from "@/lib/dashboardUploadContext";
import type { Id } from "@convex/_generated/dataModel";
import ReviewPage from "../../app/routes/-review";
import SharePage from "../../app/routes/-share";
import WatchPage from "../../app/routes/-watch";
import { useVideoUploadManager } from "../../app/routes/dashboard/-useVideoUploadManager";
import ScriptPage from "../../app/routes/dashboard/-script";
import VideoPage from "../../app/routes/dashboard/-video";
import { NoteThreads } from "@/components/scripts/NoteThreads";
import { useReplies } from "@/components/scripts/useReplies";
import { fake, useFake } from "./stubs/fake";
import "../../app/app.css";

const DAY_MS = 24 * 60 * 60 * 1000;
const createdAt = Date.now() - DAY_MS;

const video = (id: string) => ({
  _id: id,
  _creationTime: createdAt,
  title: `Cut ${id}`,
  publicId: id,
  duration: 20,
  status: "ready",
  visibility: "public",
  workflowStatus: "review",
  role: "owner",
  uploaderName: "Ana",
  projectId: "project",
  versionStackId: "v1",
  versionNumber: id === "v1" ? 1 : 2,
  isLatestVersion: id !== "v1",
  s3Key: "original.mp4",
  bucketPlayback: { prefix: `review/${id}` },
});

const comments = [2, 6, 10, 14].map((timestampSeconds, index) => ({
  _id: `note-${index}`,
  _creationTime: createdAt,
  videoId: "v1",
  userName: "Ana",
  text: `Note ${index}`,
  timestampSeconds,
  resolved: false,
  replies: [],
}));

let grants = 0;
let sessions = 0;
const newSession = () => ({ url: `/sample.mp4?session=${++sessions}`, posterUrl: "" });

fake.params = {
  teamSlug: "team",
  projectId: "project",
  videoId: "v1",
  publicId: "v1",
  token: "link",
  resolvedNotes: "b",
};
fake.queries = {
  "workspace:resolveContext": ({ videoId }) => ({
    isCanonical: true,
    canonicalPath: "/page",
    team: { _id: "team", slug: "team", role: "owner" },
    project: { _id: "project", name: "Project" },
    video: { _id: videoId },
  }),
  "videos:get": ({ videoId }) => video(String(videoId)),
  "videos:listVersions": () => [video("v2"), video("v1")],
  "videos:listPublicVersions": () => [video("v2"), video("v1")],
  "videos:getByPublicId": ({ publicId }) => ({ video: video(String(publicId)) }),
  "videos:getByShareGrant": () => ({
    video: video("v1"),
    allowDownload: true,
    grantExpiresAt: createdAt + 2 * DAY_MS,
  }),
  "shareLinks:getByToken": () => ({ status: "ok" }),
  "shareLinks:list": () => [],
  "comments:list": () => comments,
  "comments:getThreaded": () => comments,
  "comments:getThreadedForPublic": () => comments,
  "comments:getThreadedForShareGrant": () => comments,
  "videoPresence:list": () => [],
  "teams:list": () => [],
  // Version 1 was sent, and nothing was changed since.
  "scripts:get": () => ({
    _id: "script",
    projectId: "project",
    projectName: "Project",
    title: "Script",
    scenes: [{ id: "scene", picture: "Dawn.", sound: "Piano." }],
    frames: {},
    draftRevision: 3,
    updatedByName: "Ana",
    latestVersion: 1,
    editedSinceSent: false,
    role: "owner",
    versions: [
      {
        number: 1,
        title: "Script",
        message: null,
        sentByName: "Ana",
        sentAt: createdAt,
        status: "in_review",
        reviewers: [],
      },
    ],
  }),
  "scriptNotes:list": () => [],
  "scriptCuts:list": () => [],
  // A script that was approved in version 1; version 2 waits for an answer.
  "scriptReview:open": ({ version = 2 }) => ({
    status: "ok",
    teamName: "Team",
    reviewer: { email: "leo@example.test", name: "Leo" },
    title: "Script",
    message: null,
    sentByName: "Ana",
    sentAt: createdAt,
    number: version,
    versions: [2, 1],
    isLatest: version === 2,
    decision: version === 1 ? { outcome: "approved", note: null, decidedAt: createdAt } : null,
    scenes: [{ id: "scene", picture: "Dawn.", sound: "Piano." }],
    base: null,
    frames: {},
    notes: [],
  }),
};
fake.actions = {
  "shareLinks:issueAccessGrant": () => ({ ok: true, grantToken: `grant-${++grants}` }),
  "videoActions:getPlaybackSession": newSession,
  "videoActions:getPublicPlaybackSession": newSession,
  "videoActions:getSharedPlaybackSession": newSession,
  "videoPresence:heartbeat": () => ({ roomToken: "room", sessionToken: "session" }),
  "videos:create": () => "new-video",
  "videoActions:initiateVideoUpload": () => ({ strategy: "single", url: "/stored", key: "key" }),
};

function UploadPage() {
  const manager = useVideoUploadManager();
  return (
    <div>
      <input
        type="file"
        aria-label="File"
        onChange={(event) =>
          void manager.uploadFilesToProject(
            "project" as Id<"projects">,
            Array.from(event.target.files ?? []),
          )
        }
      />
      {manager.uploads.map((upload) => (
        <UploadProgress
          key={upload.id}
          fileName={upload.file.name}
          fileSize={upload.file.size}
          progress={upload.progress}
          status={upload.status}
          error={upload.error}
          onCancel={() => manager.cancelUpload(upload.id)}
          onRetryProcessing={
            upload.canRetryProcessing ? () => void manager.retryProcessing(upload.id) : undefined
          }
        />
      ))}
    </div>
  );
}

// A scene's storyboard picture.
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>')}`;

const scriptNote = (id: string, resolved: boolean) => ({
  _id: id,
  parentId: null,
  sceneId: "scene",
  versionNumber: 1,
  authorName: "Leo",
  text: `Note ${id}`,
  createdAt,
  resolved,
  isMine: false,
});

/** Two scenes' places for notes. The notes go to the second one with `moved`. */
function NotesPage() {
  const { resolvedNotes, moved } = useFake().params;
  const add = useMutation(api.scriptNotes.add) as unknown as (args: object) => Promise<void>;
  const replies = useReplies();
  const notes = ["a", "b"].map((id) => scriptNote(id, resolvedNotes.includes(id)) as never);
  const place = (own: never[], canStart: boolean) => (
    <NoteThreads
      notes={own}
      sceneId="scene"
      versionNumber={1}
      pictureUrl={PICTURE}
      canStart={canStart}
      actions={{
        replies,
        add: (text, where, drawing) => add({ text, ...where, drawing }),
        resolve: async () => {},
      }}
    />
  );
  return (
    <>
      <section aria-label="Scene">{place(moved ? [] : notes, true)}</section>
      <section aria-label="Whole script">{place(moved ? notes : [], false)}</section>
    </>
  );
}

const pages: Record<string, ComponentType> = {
  share: SharePage,
  watch: WatchPage,
  video: VideoPage,
  upload: UploadPage,
  notes: NotesPage,
  script: () => <ScriptPage teamSlug="team" scriptId={"script" as Id<"scripts">} />,
  review: () => <ReviewPage token="link" />,
};
const query = new URLSearchParams(location.search);
// A function that fails from the start.
const failing = query.get("fails");
if (failing) fake.fail(failing);
// A function that answers only once a test calls `settle`.
const slow = query.get("slow");
if (slow) {
  const answer = fake.actions[slow];
  fake.actions[slow] = (args) =>
    new Promise((done) => {
      fake.settle = () => done(answer(args));
    });
}
const Page = pages[query.get("page") ?? ""];

createRoot(document.getElementById("root")!).render(
  <ThemeProvider>
    <CommandPaletteProvider>
      <DashboardUploadProvider value={{ requestUpload() {}, requestVersionUpload() {} }}>
        <Page />
      </DashboardUploadProvider>
    </CommandPaletteProvider>
  </ThemeProvider>,
);
