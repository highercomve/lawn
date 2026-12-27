// A project's drive: folders and files, with upload (files, folders, a cut,
// or drag and drop) and download (a file, or a whole folder).

import { h, clear, append, formatBytes, timeAgo, plural } from "../dom.js";
import { cmd, convex, errorText, droppedPath } from "../bridge.js";
import { state, on } from "../state.js";
import { projectBar } from "./project.js";
import { createPlayer } from "./player.js";

const PAGE = 100;

export function mountDrive(root, { projectId, folderId }) {
  let disposed = false;
  const model = {
    project: null, // projects:get
    crumbs: [], // projects:breadcrumb
    folder: null, // projectAssets:getFolder
    files: [],
    done: true,
    cursor: null,
    loading: true,
    loadingMore: false,
    error: null,
    notice: null, // { kind: "ok" | "error" | "warn", text, link? }
    creating: false,
    newName: "",
    createError: "",
    dropping: false,
    preview: null, // { file, loading, data, error }
  };
  const view = h("div.view.drive");
  // The preview is redrawn only when it changes, so a playing video isn't
  // rebuilt by every other redraw.
  const topSlot = h("div.slot");
  const previewSlot = h("div.slot");
  const listSlot = h("div.slot");
  view.append(
    topSlot,
    h("div.scroll", previewSlot, listSlot),
    h("div.drop-hint", "Drop files or folders to upload them here"),
  );
  root.append(view);

  const bar = projectBar({
    projectId,
    tab: "files",
    redraw: () => draw(),
    refresh: () => load(),
    onRenamed: (name) => {
      if (model.project) model.project = { ...model.project, name };
    },
  });

  const args = (extra) => (folderId ? { projectId, folderId, ...extra } : { projectId, ...extra });

  // ------------------------------------------------------------- loading

  async function load() {
    model.loading = true;
    model.error = null;
    draw();
    try {
      const [project, crumbs, folder] = await Promise.all([
        model.project || convex("projects:get", { projectId }),
        model.crumbs.length ? model.crumbs : convex("projects:breadcrumb", { projectId }),
        convex("projectAssets:getFolder", args()),
      ]);
      if (!folder)
        throw new Error(
          "That folder doesn't exist any more. It may have been deleted. Go back to the project's drive.",
        );
      const page = await convex(
        "projectAssets:list",
        args({ paginationOpts: { numItems: PAGE, cursor: null } }),
      );
      if (disposed) return;
      model.project = project;
      model.crumbs = crumbs;
      model.folder = folder;
      model.files = page.page;
      model.done = page.isDone;
      model.cursor = page.continueCursor;
    } catch (error) {
      model.error = errorText(error);
    }
    model.loading = false;
    draw();
  }

  async function loadMore() {
    model.loadingMore = true;
    draw();
    try {
      const page = await convex(
        "projectAssets:list",
        args({ paginationOpts: { numItems: PAGE, cursor: model.cursor } }),
      );
      model.files = model.files.concat(page.page);
      model.done = page.isDone;
      model.cursor = page.continueCursor;
    } catch (error) {
      model.notice = { kind: "error", text: errorText(error) };
    }
    model.loadingMore = false;
    draw();
  }

  /** Reload the listing without the spinner, after something changed. */
  async function quietReload() {
    try {
      const [folder, page] = await Promise.all([
        convex("projectAssets:getFolder", args()),
        convex("projectAssets:list", args({ paginationOpts: { numItems: PAGE, cursor: null } })),
      ]);
      if (disposed || !folder) return;
      model.folder = folder;
      model.files = page.page;
      model.done = page.isDone;
      model.cursor = page.continueCursor;
      draw();
    } catch (_) {
      // The next manual refresh will say what is wrong.
    }
  }

  // -------------------------------------------------------------- helpers

  const canWrite = () => model.project && model.project.role !== "viewer";
  const driveName = () => (model.project ? model.project.name : "Project");

  function say(kind, text, link) {
    model.notice = { kind, text, link };
    draw();
  }

  async function startTransfer(name, payload, origin) {
    try {
      const id = await cmd(name, payload);
      if (origin) state.origins.set(id, origin);
      return id;
    } catch (error) {
      say("error", errorText(error));
      return null;
    }
  }

  function here() {
    return { projectId, folderId: folderId || null };
  }

  // -------------------------------------------------------------- actions

  async function uploadFile() {
    let path;
    try {
      path = await cmd("pick_file", { title: "Choose a file to upload" });
    } catch (error) {
      return say("error", errorText(error));
    }
    if (!path) return;
    uploadPaths([path]);
  }

  async function uploadFolder() {
    let path;
    try {
      path = await cmd("pick_folder", { title: "Choose a folder to upload" });
    } catch (error) {
      return say("error", errorText(error));
    }
    if (!path) return;
    uploadPaths([path]);
  }

  async function uploadPaths(paths) {
    const payload = { projectId, paths };
    if (folderId) payload.folderId = folderId;
    const id = await startTransfer("upload_paths", payload, here());
    if (id !== null) say("ok", "Upload started. Progress is under Transfers.", "#/transfers");
  }

  async function downloadFolderHere(name) {
    let dest;
    try {
      dest = await cmd("pick_folder", { title: "Download into which folder?" });
    } catch (error) {
      return say("error", errorText(error));
    }
    if (!dest) return;
    const payload = { projectId, name, dest };
    if (folderId) payload.folderId = folderId;
    const id = await startTransfer("download_folder", payload, null);
    if (id !== null)
      say(
        "ok",
        `Downloading "${name}". It will be a new folder in the one you chose; nothing is overwritten.`,
        "#/transfers",
      );
  }

  async function downloadSubfolder(folder) {
    let dest;
    try {
      dest = await cmd("pick_folder", { title: "Download into which folder?" });
    } catch (error) {
      return say("error", errorText(error));
    }
    if (!dest) return;
    const id = await startTransfer(
      "download_folder",
      { projectId, folderId: folder._id, name: folder.name, dest },
      null,
    );
    if (id !== null)
      say(
        "ok",
        `Downloading "${folder.name}". It will be a new folder in the one you chose; nothing is overwritten.`,
        "#/transfers",
      );
  }

  async function downloadOne(file) {
    let dest;
    try {
      dest = await cmd("pick_folder", { title: "Save the file into which folder?" });
    } catch (error) {
      return say("error", errorText(error));
    }
    if (!dest) return;
    const id = await startTransfer(
      "download_file",
      { projectId, assetId: file._id, filename: file.filename, size: file.size, dest },
      null,
    );
    if (id !== null)
      say(
        "ok",
        `Downloading "${file.filename}". If a file with that name is there already, this one is saved as "name (1)".`,
        "#/transfers",
      );
  }

  function closePreview() {
    const p = model.preview;
    if (p && p.player) p.player.dispose();
    if (p && p.timer) clearTimeout(p.timer);
    model.preview = null;
  }

  async function showPreview(file) {
    const same = model.preview && model.preview.file._id === file._id;
    closePreview();
    if (same) {
      drawPreview();
      return draw();
    }
    const p = { file, loading: true, data: null, error: null, player: null, timer: null };
    model.preview = p;
    drawPreview();
    draw();
    try {
      p.data = await cmd("asset_preview", { assetId: file._id });
    } catch (error) {
      p.error = errorText(error);
    }
    p.loading = false;
    if (model.preview === p) drawPreview();
  }

  /** The original didn't play here: ask cutroom for a playable copy until it's ready. */
  async function preparePreview(p, why) {
    if (model.preview !== p || disposed) return;
    try {
      const r = await convex("projectAssetActions:requestPreview", { assetId: p.file._id });
      if (model.preview !== p || disposed) return;
      if (r.status === "ready") {
        p.player.say("");
        p.player.setSources([r.url]);
        return;
      }
      if (r.status === "failed") {
        p.player.say(
          `${why} cutroom couldn't make a playable copy either. Open it in another app.`,
        );
        return;
      }
      p.player.say(`${why} Preparing a copy that plays here; this takes a minute or two...`);
    } catch (error) {
      p.player.say(`${why} ${errorText(error)}`);
      return;
    }
    p.timer = setTimeout(() => preparePreview(p, why), 8000);
  }

  async function openElsewhere(file) {
    try {
      const r = await cmd("open_asset", {
        projectId,
        assetId: file._id,
        filename: file.filename,
        size: file.size,
      });
      if (r.mode === "stream") say("ok", `Opening "${file.filename}" in your player.`);
      else
        say(
          "ok",
          `Downloading a copy of "${file.filename}"; it opens when it's done. Changes to that copy aren't uploaded.`,
          "#/transfers",
        );
    } catch (error) {
      say("error", errorText(error));
    }
  }

  function previewPanel() {
    const p = model.preview;
    if (!p) return null;
    const d = p.data;
    let body;
    if (p.loading) body = h("p.empty", "Loading the preview...");
    else if (p.error) body = h("p.error-text", p.error);
    else if (d.kind === "image")
      body = h("img.preview-img", { src: d.dataUri, alt: p.file.filename });
    else if (d.kind === "text")
      body = [
        h("pre.preview-text", d.text),
        d.truncated ? h("p.hint", "Only the start of the file is shown.") : null,
      ];
    else if (d.kind === "video" && d.url) {
      if (!p.player) {
        p.player = createPlayer({
          requireVideo: true,
          onAllFailed: (why) => preparePreview(p, why),
        });
        p.player.setSources([d.url]);
      }
      body = p.player.el;
    } else if (d.kind === "video" || d.kind === "audio")
      body = h(
        "p.preview-msg",
        state.info && state.info.os === "linux"
          ? "Plays in your computer's player: use Open in another app."
          : "Opens in your computer's player after a copy is downloaded: use Open in another app.",
      );
    else body = h("p.preview-msg", "This file type can't be previewed here.");
    const inline =
      !p.loading &&
      !p.error &&
      (d.kind === "image" || d.kind === "text" || (d.kind === "video" && d.url));
    return h(
      "section.preview",
      h(
        "div.preview-head",
        h("h2.preview-name", p.file.filename),
        h("span.mono.muted", formatBytes(p.file.size)),
        h("span.spacer"),
        h(
          inline ? "button.btn.small.link" : "button.btn.small.primary",
          { onclick: () => openElsewhere(p.file) },
          "Open in another app",
        ),
        h("button.btn.small.link", { onclick: () => downloadOne(p.file) }, "Download"),
        h(
          "button.btn.small.link",
          {
            onclick: () => {
              closePreview();
              drawPreview();
              draw();
            },
          },
          "Close",
        ),
      ),
      h("div.preview-body", body),
    );
  }

  async function createFolder() {
    const name = model.newName.trim();
    if (!name) {
      model.createError = "Give the folder a name.";
      return draw();
    }
    try {
      await convex(
        "projectAssets:createFolder",
        folderId ? { projectId, parentId: folderId, name } : { projectId, name },
      );
      model.creating = false;
      model.newName = "";
      model.createError = "";
      say("ok", `Created "${name}".`);
      quietReload();
    } catch (error) {
      model.createError = errorText(error);
      draw();
    }
  }

  async function onDrop(event) {
    event.preventDefault();
    setDropping(false);
    if (!canWrite())
      return say("warn", "You have view-only access to this project, so you can't upload here.");
    const files = [...(event.dataTransfer ? event.dataTransfer.files : [])];
    if (files.length === 0) {
      return say(
        "warn",
        "No files or folders were found in that drop. Try Upload file or Upload folder.",
      );
    }
    const paths = [];
    for (const file of files) {
      const path = await droppedPath(file);
      if (path) paths.push(path);
    }
    if (paths.length === 0) {
      return say(
        "warn",
        "The dropped files or folders couldn't be read from disk. Try Upload file or Upload folder.",
      );
    }
    uploadPaths(paths);
  }

  function setDropping(on_) {
    if (model.dropping === on_) return;
    model.dropping = on_;
    view.classList.toggle("dropping", on_);
  }

  view.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  });
  view.addEventListener("dragleave", () => setDropping(false));
  view.addEventListener("drop", onDrop);

  // --------------------------------------------------------------- drawing

  function breadcrumb() {
    const trail = model.folder ? model.folder.path : [];
    const parts = [h("a.crumb", { href: `#/p/${projectId}` }, "Drive")];
    trail.forEach((c, i) => {
      parts.push(h("span.crumb-sep", "/"));
      parts.push(
        i === trail.length - 1
          ? h("span.crumb.current", c.name)
          : h("a.crumb", { href: `#/p/${projectId}/${c._id}` }, c.name),
      );
    });
    return h("nav.crumbs", parts);
  }

  function toolbar() {
    const here_ =
      model.folder && model.folder.path.length
        ? model.folder.path[model.folder.path.length - 1].name
        : `${driveName()} assets`;
    const buttons = [];
    if (canWrite()) {
      buttons.push(
        h("button.btn.primary", { onclick: uploadFile }, "Upload file"),
        h("button.btn.link", { onclick: uploadFolder }, "Upload folder"),
        model.creating
          ? null
          : h(
              "button.btn.link",
              {
                onclick: () => {
                  model.creating = true;
                  model.createError = "";
                  draw();
                },
              },
              "New folder",
            ),
      );
    }
    buttons.push(
      h("span.spacer"),
      h("button.btn.link", { onclick: () => downloadFolderHere(here_) }, "Download this folder"),
    );
    return h("div.toolbar", buttons);
  }

  function createForm() {
    if (!model.creating) return null;
    const input = h("input.text", {
      "aria-label": "Folder name",
      type: "text",
      placeholder: "Folder name",
      maxlength: 255,
      oninput: (e) => {
        model.newName = e.target.value;
      },
      onkeydown: (e) => {
        if (e.key === "Enter") createFolder();
      },
    });
    input.value = model.newName;
    return h(
      "div.create",
      h("label.field-label", "Folder name"),
      input,
      h("button.btn.primary", { onclick: createFolder }, "Create"),
      h(
        "button.btn.link",
        {
          onclick: () => {
            model.creating = false;
            draw();
          },
        },
        "Cancel",
      ),
      model.createError ? h("p.error-text", model.createError) : null,
    );
  }

  function noticeBox() {
    if (!model.notice) return null;
    const n = model.notice;
    return h(
      "div.notice." + n.kind,
      h(
        "p",
        n.text,
        n.link ? " " : null,
        n.link ? h("a", { href: n.link }, "See transfers") : null,
      ),
      h(
        "button.btn.small",
        {
          onclick: () => {
            model.notice = null;
            draw();
          },
        },
        "Dismiss",
      ),
    );
  }

  function folderRow(folder) {
    return h(
      "div.row.folder",
      h("a.row-name", { href: `#/p/${projectId}/${folder._id}` }, folder.name),
      h("span.mono.muted.row-meta", "Folder"),
      h("span.mono.muted.row-date", timeAgo(folder._creationTime)),
      h("button.btn.small.link", { onclick: () => downloadSubfolder(folder) }, "Download"),
    );
  }

  function fileRow(file) {
    const current = model.preview && model.preview.file._id === file._id;
    return h(
      "div.row.file" + (current ? ".previewed" : ""),
      h(
        "span.row-name",
        h(
          "button.linkish" + (current ? ".current" : ""),
          { title: "Preview", onclick: () => showPreview(file) },
          file.filename,
        ),
      ),
      h("span.mono.muted.row-meta", formatBytes(file.size)),
      h("span.mono.muted.row-date", timeAgo(file._creationTime)),
      h("button.btn.small.link", { onclick: () => downloadOne(file) }, "Download"),
    );
  }

  /** The last row has no hairline under it (a footer may follow it). */
  function lastMarked(rows) {
    if (rows.length) rows[rows.length - 1].classList.add("last");
    return rows;
  }

  function listing() {
    if (model.loading && !model.folder) return h("p.empty", "Loading the drive...");
    if (model.error) {
      return h(
        "div.notice.error",
        h("p", model.error),
        h("button.btn", { onclick: load }, "Try again"),
      );
    }
    const folders = model.folder ? model.folder.folders : [];
    const sorted = [...folders].sort((a, b) => a.name.localeCompare(b.name));
    if (sorted.length === 0 && model.files.length === 0) {
      return h(
        "div.empty-state",
        h(
          "h2",
          model.folder && model.folder.path.length ? "This folder is empty" : "This drive is empty",
        ),
        canWrite()
          ? h(
              "p",
              "Drop files here, or use Upload file or Upload folder. Folders keep their structure.",
            )
          : h(
              "p",
              "Nothing has been added here yet. You have view-only access, so you can't upload.",
            ),
      );
    }
    return h(
      "div.table",
      h(
        "div.row.th",
        h("span.row-name", "Name"),
        h("span.row-meta", "Size"),
        h("span.row-date", "Added"),
        h("span.row-act", ""),
      ),
      lastMarked([...sorted.map(folderRow), ...model.files.map(fileRow)]),
      model.done
        ? h(
            "p.hint.table-foot",
            `${plural(sorted.length, "folder", "folders")}, ${plural(model.files.length, "file", "files")}`,
          )
        : h(
            "button.btn",
            { onclick: loadMore, disabled: model.loadingMore },
            model.loadingMore ? "Loading..." : "Show more files",
          ),
    );
  }

  function drawPreview() {
    if (disposed) return;
    clear(previewSlot);
    const panel = previewPanel();
    if (panel) previewSlot.append(panel);
  }

  function draw() {
    if (disposed) return;
    clear(topSlot);
    append(topSlot, [
      bar.render(model.project, model.crumbs, model.loading),
      model.folder && model.folder.path.length ? breadcrumb() : null,
      model.folder || model.project ? toolbar() : null,
      createForm(),
      noticeBox(),
    ]);
    clear(listSlot);
    append(listSlot, [listing()]);
  }

  // ------------------------------------------------------------- live

  const offFinished = on("transfer-finished", (v) => {
    const origin = state.origins.get(v.id);
    if (
      v.status === "done" &&
      origin &&
      origin.projectId === projectId &&
      (origin.folderId || null) === (folderId || null)
    ) {
      quietReload();
    }
  });

  load();

  return () => {
    disposed = true;
    closePreview();
    offFinished();
    view.remove();
  };
}
