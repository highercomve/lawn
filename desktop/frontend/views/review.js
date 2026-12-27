// One review video: the player, its notes in time order with their replies,
// new notes at the player's time, reply, resolve and delete, the versions and
// the review status.

import { h, clear, append, timecode, timeAgo, plural } from "../dom.js";
import { cmd, convex, errorText, openInBrowser } from "../bridge.js";
import { state, findProject, teamById } from "../state.js";
import { STATUS_TEXT, WORKFLOW_TEXT } from "./videos.js";
import { createPlayer } from "./player.js";

/** "1:05", "65", "1:02:03" -> seconds, or null. */
export function parseTimecode(text) {
  const t = String(text || "").trim();
  if (!/^\d+(:\d{1,2}){0,2}$/.test(t)) return null;
  return t.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

export function mountReview(root, { videoId }) {
  let disposed = false;
  const model = {
    video: null,
    project: null, // projects:get, for the name and the team
    versions: [],
    threads: null,
    loading: true,
    error: null,
    notice: null, // { kind, text }
    draft: { text: "", at: "0:00", sending: false, error: "" },
    replying: new Map(), // commentId -> { text, sending, error }
    busy: new Map(), // commentId -> "resolving" | "deleting"
    failed: new Map(), // commentId -> message
    confirmDelete: null, // commentId
    statusBusy: false,
  };
  const view = h("div.view.review");
  // Only the slots are redrawn: the player is built once and stays put.
  const headSlot = h("div.slot");
  const factsSlot = h("div.slot");
  const noticeSlot = h("div.slot");
  const playerSlot = h("div.slot");
  const notesSlot = h("div.slot");
  const processingSlot = h("div.slot");
  const scroll = h("div.scroll", playerSlot, processingSlot, notesSlot);
  view.append(headSlot, factsSlot, noticeSlot, scroll);
  root.append(view);
  let player = null;

  async function startPlayer() {
    const v = model.video;
    if (player || !v || v.status !== "ready") return;
    player = createPlayer({
      onAllFailed: (text) =>
        player.say(
          state.info && state.info.os === "linux"
            ? `${text} Try Play in another app.`
            : `${text} Try Open in browser.`,
        ),
    });
    playerSlot.append(player.el);
    draw(); // the notes' timecodes now seek
    const urls = [];
    try {
      urls.push((await convex("videoActions:getPlaybackSession", { videoId })).url);
    } catch (_) {
      // Not processed for streaming: the original may still play.
    }
    try {
      urls.push((await convex("videoActions:getOriginalPlaybackUrl", { videoId })).url);
    } catch (_) {
      // No original kept.
    }
    if (disposed || !player) return;
    if (urls.length === 0)
      return player.say("This video has nothing to play yet. Refresh in a moment.");
    player.setSources(urls);
  }

  function drawMarkers() {
    if (!player || !model.threads) return;
    player.setMarkers(
      model.threads.map((n) => ({
        t: n.timestampSeconds,
        resolved: n.resolved,
        label: n.userName,
      })),
    );
  }

  /** Put the player's time in the new note's field (and pause, as a reviewer would). */
  function takeTime() {
    if (!player) return;
    if (player.playing) player.pause();
    model.draft.at = timecode(player.currentTime);
    model.draft.atExact = player.currentTime;
  }

  async function load() {
    model.loading = true;
    model.error = null;
    draw();
    try {
      const [video, threads, versions] = await Promise.all([
        convex("videos:get", { videoId }),
        convex("comments:getThreaded", { videoId }),
        convex("videos:listVersions", { videoId }),
      ]);
      const project = await convex("projects:get", { projectId: video.projectId });
      if (disposed) return;
      model.video = video;
      model.project = project;
      model.threads = threads;
      model.versions = versions;
    } catch (error) {
      model.error = errorText(error);
    }
    model.loading = false;
    draw();
    startPlayer();
  }

  async function reloadNotes() {
    try {
      model.threads = await convex("comments:getThreaded", { videoId });
    } catch (error) {
      model.notice = { kind: "error", text: errorText(error) };
    }
    draw();
  }

  const say = (kind, text) => {
    model.notice = { kind, text };
    draw();
  };

  // ------------------------------------------------------------- actions

  async function addNote() {
    const d = model.draft;
    const text = d.text.trim();
    // The exact player time when the field still shows what it put there.
    const at =
      d.atExact !== undefined && d.at === timecode(d.atExact) ? d.atExact : parseTimecode(d.at);
    if (!text) {
      d.error = "Write the note first.";
      return draw();
    }
    if (at === null) {
      d.error = 'Write the time as minutes and seconds, like "1:05".';
      return draw();
    }
    if (model.video && model.video.duration && at > model.video.duration) {
      d.error = `The video is ${timecode(model.video.duration)} long.`;
      return draw();
    }
    d.sending = true;
    d.error = "";
    draw();
    try {
      await convex("comments:create", { videoId, text, timestampSeconds: at });
      model.draft = { text: "", at: d.at, atExact: d.atExact, sending: false, error: "" };
      await reloadNotes();
    } catch (error) {
      d.sending = false;
      d.error = errorText(error);
      draw();
    }
  }

  async function sendReply(note) {
    const draft = model.replying.get(note._id);
    const text = (draft.text || "").trim();
    if (!text) {
      draft.error = "Write something first.";
      return draw();
    }
    draft.sending = true;
    draft.error = "";
    draw();
    try {
      await convex("comments:create", {
        videoId,
        text,
        timestampSeconds: note.timestampSeconds,
        parentId: note._id,
      });
      model.replying.delete(note._id);
      await reloadNotes();
    } catch (error) {
      draft.sending = false;
      draft.error = errorText(error);
      draw();
    }
  }

  async function toggleResolved(note) {
    model.busy.set(note._id, "resolving");
    model.failed.delete(note._id);
    draw();
    try {
      await convex("comments:toggleResolved", { commentId: note._id });
      await reloadNotes();
    } catch (error) {
      model.failed.set(note._id, errorText(error));
    }
    model.busy.delete(note._id);
    draw();
  }

  async function remove(note) {
    model.busy.set(note._id, "deleting");
    model.failed.delete(note._id);
    model.confirmDelete = null;
    draw();
    try {
      await convex("comments:remove", { commentId: note._id });
      await reloadNotes();
    } catch (error) {
      model.failed.set(note._id, errorText(error));
    }
    model.busy.delete(note._id);
    draw();
  }

  async function setStatus(workflowStatus) {
    if (!model.video || model.video.workflowStatus === workflowStatus) return;
    model.statusBusy = true;
    draw();
    try {
      await convex("videos:updateWorkflowStatus", { videoId, workflowStatus });
      model.video = { ...model.video, workflowStatus };
    } catch (error) {
      say("error", errorText(error));
    }
    model.statusBusy = false;
    draw();
  }

  async function playElsewhere() {
    try {
      await cmd("open_video", { videoId });
      say("ok", "Opening the original in your video player.");
    } catch (error) {
      say("error", errorText(error));
    }
  }

  function webUrl() {
    const v = model.video;
    const team = model.project && teamById(model.project.teamId);
    return v && team
      ? `${state.info.baseUrl}/dashboard/${team.slug}/${v.projectId}/${v._id}`
      : null;
  }

  async function openWeb() {
    const url = webUrl();
    if (!url) return say("error", "The team of this video isn't known yet. Refresh and try again.");
    try {
      await openInBrowser(url);
    } catch (error) {
      say("error", errorText(error));
    }
  }

  // ------------------------------------------------------------- drawing

  const isProcessing = () => !player && model.video?.status === "processing";

  function header() {
    const v = model.video;
    const found = v ? findProject(v.projectId) : null;
    const projectName = model.project ? model.project.name : found ? found.project.name : "Project";
    return h(
      "header.head",
      h(
        "div",
        h(
          "p.eyebrow",
          v ? h("a", { href: `#/pv/${v.projectId}` }, projectName) : "Video",
          v && v.versionNumber > 1 ? `  /  version ${v.versionNumber}` : "",
        ),
        h("h1.display", v ? v.title || "Untitled" : "Loading..."),
      ),
      h(
        "div.head-actions",
        isProcessing()
          ? null
          : h(
              "button.btn.link",
              { onclick: load, disabled: model.loading },
              model.loading ? "Loading..." : "Refresh",
            ),
        v && v.status === "ready" && state.info && state.info.os === "linux"
          ? h("button.btn.link", { onclick: playElsewhere }, "Play in another app")
          : null,
        v ? h("button.btn.link", { onclick: openWeb }, "Open in browser") : null,
      ),
    );
  }

  function facts() {
    const v = model.video;
    if (!v) return null;
    const canSet = v.role && v.role !== "viewer" && v.status === "ready";
    const statusButtons = Object.entries(WORKFLOW_TEXT).map(([key, label]) =>
      h(
        "button.btn.small" + (v.workflowStatus === key ? ".primary" : ""),
        {
          onclick: () => setStatus(key),
          disabled: !canSet || model.statusBusy,
          "aria-pressed": v.workflowStatus === key ? "true" : "false",
        },
        label,
      ),
    );
    const versions =
      model.versions.length > 1
        ? h(
            "div.versions",
            h("span.eyebrow", "Versions"),
            [...model.versions]
              .sort((a, b) => b.versionNumber - a.versionNumber)
              .map((ver) =>
                ver._id === v._id
                  ? h("span.tag.current", `v${ver.versionNumber}`)
                  : h("a.tag", { href: `#/v/${ver._id}` }, `v${ver.versionNumber}`),
              ),
          )
        : null;
    return h(
      "div.toolbar.facts",
      v.status === "ready"
        ? h("div.status-set", { role: "group", "aria-label": "Review status" }, statusButtons)
        : h("span.tag", STATUS_TEXT[v.status] || v.status),
      versions,
      h("span.spacer"),
      h(
        "span.mono.muted",
        [
          v.duration ? timecode(v.duration) : null,
          v.uploaderName ? `by ${v.uploaderName}` : null,
          timeAgo(v._creationTime),
        ]
          .filter(Boolean)
          .join("  /  "),
      ),
    );
  }

  function newNote() {
    const v = model.video;
    if (!v) return null;
    const d = model.draft;
    const text = h("textarea.reply", {
      "aria-label": "New note",
      rows: 3,
      placeholder: player ? "Write a note at this moment of the video" : "Write a note",
      oninput: (e) => {
        d.text = e.target.value;
      },
      onfocus: () => {
        if (!d.text && player) {
          takeTime();
          at.value = d.at;
        }
      },
    });
    text.value = d.text;
    // Without a player there's no moment to start from: the timecode is
    // typed by hand, so the field starts empty.
    if (!player && d.at === "0:00") d.at = "";
    const at = h("input.text.tc-input", {
      "aria-label": player ? "Time in the video" : "Timecode",
      type: "text",
      placeholder: player ? "0:00" : "m:ss",
      maxlength: 9,
      oninput: (e) => {
        d.at = e.target.value;
      },
      onkeydown: (e) => {
        if (e.key === "Enter") addNote();
      },
    });
    at.value = d.at;
    const now = player
      ? h(
          "button.btn.link",
          {
            title: "Use the player's time",
            onclick: () => {
              takeTime();
              at.value = d.at;
            },
          },
          "Now",
        )
      : null;
    return h(
      "section.new-note",
      text,
      h(
        "div.actions",
        h("label.mono.muted", player ? "At" : "Timecode"),
        at,
        now,
        h(
          "button.btn.primary",
          { onclick: addNote, disabled: d.sending },
          d.sending ? "Adding..." : "Add note",
        ),
      ),
      d.error ? h("p.error-text", d.error) : null,
    );
  }

  function replyBox(note) {
    const draft = model.replying.get(note._id);
    if (!draft) return null;
    const input = h("textarea.reply", {
      "aria-label": "Your reply",
      rows: 2,
      placeholder: "Write a reply.",
      oninput: (e) => {
        draft.text = e.target.value;
      },
    });
    input.value = draft.text || "";
    return h(
      "div.reply-box",
      input,
      draft.error ? h("p.error-text", draft.error) : null,
      h(
        "div.actions",
        h(
          "button.btn.primary",
          { onclick: () => sendReply(note), disabled: draft.sending },
          draft.sending ? "Sending..." : "Send reply",
        ),
        h(
          "button.btn.link",
          {
            onclick: () => {
              model.replying.delete(note._id);
              draw();
            },
          },
          "Cancel",
        ),
      ),
    );
  }

  function deleteButtons(note) {
    const busy = model.busy.get(note._id);
    if (model.confirmDelete === note._id) {
      return [
        h(
          "button.btn.danger-solid",
          { onclick: () => remove(note), disabled: Boolean(busy) },
          note.replies && note.replies.length
            ? `Delete with ${plural(note.replies.length, "reply", "replies")}`
            : "Delete it",
        ),
        h(
          "button.btn",
          {
            onclick: () => {
              model.confirmDelete = null;
              draw();
            },
          },
          "Keep",
        ),
      ];
    }
    return [
      h(
        "button.btn.link.danger",
        {
          onclick: () => {
            model.confirmDelete = note._id;
            draw();
          },
          disabled: Boolean(busy),
        },
        busy === "deleting" ? "Deleting..." : "Delete",
      ),
    ];
  }

  function reply(r, editing) {
    return h(
      "div.reply-item",
      h(
        "div.note-top",
        h("span.note-author", r.userName || "Someone"),
        h("span.spacer"),
        h("span.mono.muted", timeAgo(r._creationTime)),
        // No actions while the thread's reply box is open.
        editing ? null : h("span.reply-actions", deleteButtons(r)),
      ),
      h("p.note-text", r.text),
      model.failed.has(r._id) ? h("p.error-text", model.failed.get(r._id)) : null,
    );
  }

  function noteCard(note) {
    const busy = model.busy.get(note._id);
    const card = h(
      "article.note" + (note.resolved ? ".resolved" : ""),
      h(
        "div.note-top",
        player
          ? h(
              "button.mono.tc.tc-seek",
              {
                title: "Go to this moment",
                onclick: () => {
                  player.seek(note.timestampSeconds);
                  playerSlot.scrollIntoView({ block: "start" });
                },
              },
              timecode(note.timestampSeconds),
            )
          : h("span.mono.tc", timecode(note.timestampSeconds)),
        h("span.note-author", note.userName || "Someone"),
        note.resolved ? h("span.tag", "resolved") : null,
        h("span.spacer"),
        h("span.mono.muted", timeAgo(note._creationTime)),
      ),
      h("p.note-text", note.text),
      model.failed.has(note._id) ? h("p.error-text", model.failed.get(note._id)) : null,
      (note.replies || []).length
        ? h(
            "div.replies",
            note.replies.map((r) => reply(r, model.replying.has(note._id))),
          )
        : null,
      replyBox(note),
      // While its reply box is open, the box's Send reply and Cancel are the
      // thread's only actions.
      model.replying.has(note._id)
        ? null
        : h(
            "div.actions",
            [
              h(
                "button.btn" + (note.resolved ? ".link" : ".primary"),
                { onclick: () => toggleResolved(note), disabled: Boolean(busy) },
                busy === "resolving" ? "Saving..." : note.resolved ? "Reopen" : "Mark resolved",
              ),
              h(
                "button.btn.link",
                {
                  onclick: () => {
                    model.replying.set(note._id, { text: "", sending: false, error: "" });
                    draw(note._id);
                  },
                },
                "Reply",
              ),
            ],
            deleteButtons(note),
          ),
    );
    card.setAttribute("data-note-id", note._id);
    return card;
  }

  function notes() {
    if (model.error) {
      return h(
        "div.notice.error",
        h("p", model.error),
        h("button.btn", { onclick: load }, "Try again"),
      );
    }
    if (model.threads === null) return h("p.empty", "Loading the notes...");
    const open = model.threads.filter((n) => !n.resolved).length;
    return [
      h("p.eyebrow.notes-count", `${plural(model.threads.length, "note", "notes")}, ${open} open`),
      model.threads.length === 0
        ? h("div.review-empty", h("h2", "No notes yet"), h("p", "Add the first one above."))
        : h("div.list", model.threads.map(noteCard)),
    ];
  }

  function noticeBox() {
    const n = model.notice;
    if (!n) return null;
    return h(
      "div.notice." + n.kind,
      h("p", n.text),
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

  function processing() {
    if (!isProcessing()) return null;
    return h(
      "div.review-processing",
      h("p", "This video is still processing. The player appears here when it's ready."),
      h("button.btn.link", { onclick: load, disabled: model.loading }, "Refresh"),
    );
  }

  function draw(revealNoteId) {
    if (disposed) return;
    for (const [slot, content] of [
      [headSlot, header()],
      [factsSlot, facts()],
      [noticeSlot, noticeBox()],
      [processingSlot, processing()],
      [notesSlot, [newNote(), notes()]],
    ]) {
      clear(slot);
      append(slot, [content]);
    }
    drawMarkers();
    if (revealNoteId) {
      const card = notesSlot.querySelector(`[data-note-id="${revealNoteId}"]`);
      card?.scrollIntoView({ block: "nearest" });
    }
  }

  load();

  return () => {
    disposed = true;
    if (player) player.dispose();
    player = null;
    view.remove();
  };
}
