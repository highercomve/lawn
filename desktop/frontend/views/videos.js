// A project's review videos: the latest version of each, newest first.

import { h, clear, append, timeAgo, plural } from "../dom.js";
import { cmd, convex, errorText } from "../bridge.js";
import { on } from "../state.js";
import { projectBar } from "./project.js";

const PAGE = 50;

export const STATUS_TEXT = {
  uploading: "Uploading",
  processing: "Processing",
  ready: "Ready",
  failed: "Failed",
};

export const WORKFLOW_TEXT = { review: "In review", rework: "Needs changes", done: "Approved" };

export function mountVideos(root, { projectId }) {
  let disposed = false;
  const model = {
    project: null,
    crumbs: [],
    videos: [],
    done: true,
    cursor: null,
    loading: true,
    loadingMore: false,
    error: null,
    notice: null,
  };
  const view = h("div.view.videos");
  root.append(view);

  const bar = projectBar({
    projectId,
    tab: "videos",
    redraw: draw,
    refresh: load,
    onRenamed: (name) => {
      if (model.project) model.project = { ...model.project, name };
    },
  });

  async function load() {
    model.loading = true;
    model.error = null;
    draw();
    try {
      const [project, crumbs, page] = await Promise.all([
        convex("projects:get", { projectId }),
        convex("projects:breadcrumb", { projectId }),
        convex("videos:list", { projectId, paginationOpts: { numItems: PAGE, cursor: null } }),
      ]);
      if (disposed) return;
      model.project = project;
      model.crumbs = crumbs;
      model.videos = page.page;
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
      const page = await convex("videos:list", {
        projectId,
        paginationOpts: { numItems: PAGE, cursor: model.cursor },
      });
      model.videos = model.videos.concat(page.page);
      model.done = page.isDone;
      model.cursor = page.continueCursor;
    } catch (error) {
      model.notice = { kind: "error", text: errorText(error) };
    }
    model.loadingMore = false;
    draw();
  }

  async function uploadCut() {
    let path;
    try {
      path = await cmd("pick_video");
      if (!path) return;
      await cmd("upload_video", { projectId, path });
      model.notice = {
        kind: "ok",
        text: "Uploading the cut. Progress is under Transfers; it's listed here once cutroom has processed it.",
        link: "#/transfers",
      };
    } catch (error) {
      model.notice = { kind: "error", text: errorText(error) };
    }
    draw();
  }

  function toolbar() {
    if (!model.project || model.project.role === "viewer") return null;
    return h(
      "div.toolbar",
      h("button.btn.primary", { onclick: uploadCut }, "Upload a cut"),
      h("span.spacer"),
      h(
        "span.mono.muted",
        plural(model.videos.length, "video", "videos") + (model.done ? "" : "+"),
      ),
    );
  }

  function noticeBox() {
    const n = model.notice;
    if (!n) return null;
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

  function videoRow(video) {
    const notes = video.commentCountIsCapped
      ? "200+ notes"
      : plural(video.commentCount || 0, "note", "notes");
    const chip =
      video.status === "ready"
        ? { review: "review", rework: "rework", done: "done" }[video.workflowStatus] || "review"
        : video.status === "failed"
          ? "failed"
          : "busy";
    const status =
      video.status === "ready"
        ? WORKFLOW_TEXT[video.workflowStatus] || video.workflowStatus
        : STATUS_TEXT[video.status] || video.status;
    return h(
      "a.row.video-row",
      { href: `#/v/${video._id}` },
      h(
        "span.row-name",
        h("span.video-title", video.title || "Untitled"),
        video.versionNumber > 1 ? h("span.tag", `v${video.versionNumber}`) : null,
      ),
      h("span.row-status", h(`span.chip.chip-${chip}`, status)),
      h("span.mono.soft.row-meta", notes),
      h("span.mono.muted.row-date", timeAgo(video._creationTime)),
    );
  }

  function listing() {
    if (model.loading && model.videos.length === 0 && !model.error)
      return h("p.empty", "Loading the videos...");
    if (model.error) {
      return h(
        "div.notice.error",
        h("p", model.error),
        h("button.btn", { onclick: load }, "Try again"),
      );
    }
    if (model.videos.length === 0) {
      return h(
        "div.empty-state",
        h("h2", "No videos yet"),
        model.project && model.project.role !== "viewer"
          ? h("p", "Upload a cut to start collecting notes on it.")
          : h("p", "Videos appear here after the team uploads them."),
      );
    }
    return h(
      "div.table",
      h(
        "div.row.th",
        h("span.row-name", "Title"),
        h("span.row-status", "Status"),
        h("span.row-meta", "Notes"),
        h("span.row-date", "Added"),
      ),
      model.videos.map(videoRow),
      model.done
        ? null
        : h(
            "button.btn",
            { onclick: loadMore, disabled: model.loadingMore },
            model.loadingMore ? "Loading..." : "Show more videos",
          ),
    );
  }

  function draw() {
    if (disposed) return;
    clear(view);
    append(view, [
      bar.render(model.project, model.crumbs, model.loading),
      toolbar(),
      noticeBox(),
      h("div.scroll", listing()),
    ]);
  }

  // A cut finished uploading: it shows up once processed, so look again.
  const off = on("transfer-finished", (v) => {
    if (v.status === "done" && v.kind === "video") load();
  });

  load();

  return () => {
    disposed = true;
    off();
    view.remove();
  };
}
