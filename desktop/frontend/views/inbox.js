// Open notes from other people across every project, newest first.

import { h, clear, append, timecode, timeAgo, plural } from "../dom.js";
import { cmd, convex, errorText, openInBrowser } from "../bridge.js";
import { state, on, emit } from "../state.js";

export function mountInbox(root) {
  let disposed = false;
  let loading = false;
  const replying = new Map(); // commentId -> { text, sending, error }
  const busy = new Map(); // commentId -> "resolving"
  const failed = new Map(); // commentId -> message
  const sent = new Set(); // commentIds with a reply just sent

  const view = h("div.view.inbox");
  root.append(view);

  async function refresh() {
    if (loading) return;
    loading = true;
    state.inbox.error = null;
    draw();
    try {
      state.inbox.items = await cmd("inbox_refresh");
      state.inbox.refreshedAt = Date.now();
    } catch (error) {
      state.inbox.error = errorText(error);
    }
    loading = false;
    if (disposed) return;
    markRead();
    draw();
  }

  function markRead() {
    if (state.unread !== 0) {
      state.unread = 0;
      emit("sidebar");
    }
    cmd("inbox_mark_read").catch(() => {});
  }

  async function resolve(item) {
    busy.set(item.commentId, "resolving");
    failed.delete(item.commentId);
    draw();
    try {
      await convex("comments:toggleResolved", { commentId: item.commentId });
      state.inbox.items = state.inbox.items.filter((i) => i.commentId !== item.commentId);
      replying.delete(item.commentId);
    } catch (error) {
      failed.set(item.commentId, errorText(error));
    }
    busy.delete(item.commentId);
    draw();
  }

  async function sendReply(item) {
    const draft = replying.get(item.commentId);
    const text = (draft && draft.text ? draft.text : "").trim();
    if (!text) {
      draft.error = "Write something first.";
      return draw();
    }
    draft.sending = true;
    draft.error = "";
    draw();
    try {
      await convex("comments:create", {
        videoId: item.videoId,
        text,
        timestampSeconds: item.timestampSeconds,
        parentId: item.commentId,
      });
      replying.delete(item.commentId);
      sent.add(item.commentId);
    } catch (error) {
      draft.sending = false;
      draft.error = errorText(error);
    }
    draw();
  }

  function replyBox(item) {
    const draft = replying.get(item.commentId);
    if (!draft) return null;
    const input = h("textarea.reply", {
      "aria-label": "Your reply",
      rows: 3,
      placeholder: "Write a reply. It appears under the note on the video.",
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
          { onclick: () => sendReply(item), disabled: draft.sending },
          draft.sending ? "Sending..." : "Send reply",
        ),
        h(
          "button.btn.link",
          {
            onclick: () => {
              replying.delete(item.commentId);
              draw();
            },
          },
          "Cancel",
        ),
      ),
    );
  }

  function card(item) {
    const resolving = busy.get(item.commentId) === "resolving";
    return h(
      "article.note",
      h(
        "div.note-top",
        h("span.mono.tc", timecode(item.timestampSeconds)),
        h("span.note-author", item.authorName || "Someone"),
        item.isGuest ? h("span.tag", "guest") : null,
        h("span.spacer"),
        h("span.mono.muted", timeAgo(item.createdAt)),
      ),
      h("p.note-text", item.text),
      h("p.note-where.mono", `${item.videoTitle}  /  ${item.projectName}  /  ${item.teamName}`),
      failed.has(item.commentId) ? h("p.error-text", failed.get(item.commentId)) : null,
      sent.has(item.commentId) ? h("p.ok-text", "Reply sent.") : null,
      replyBox(item),
      h(
        "div.actions",
        h(
          "button.btn.primary",
          { onclick: () => resolve(item), disabled: resolving },
          resolving ? "Resolving..." : "Mark resolved",
        ),
        h(
          "button.btn.link",
          {
            onclick: () => {
              sent.delete(item.commentId);
              replying.set(
                item.commentId,
                replying.get(item.commentId) || { text: "", sending: false, error: "" },
              );
              draw();
            },
          },
          "Reply",
        ),
        h("a.btn.link", { href: `#/v/${item.videoId}` }, "Open video"),
        h("button.btn.link", { onclick: () => open(item) }, "Open in browser"),
      ),
    );
  }

  async function open(item) {
    try {
      await openInBrowser(state.info.baseUrl + item.webPath);
    } catch (error) {
      failed.set(item.commentId, errorText(error));
      draw();
    }
  }

  function banner() {
    const parts = [];
    if (state.inbox.error) {
      parts.push(
        h(
          "div.notice.error",
          h("p", state.inbox.error),
          h("button.btn", { onclick: refresh }, "Try again"),
        ),
      );
    }
    if (!state.inbox.status.ok && state.inbox.status.message) {
      parts.push(h("div.notice.warn", h("p", state.inbox.status.message)));
    }
    return parts;
  }

  function body() {
    const items = state.inbox.items;
    if (items === null) {
      return loading || !state.inbox.error ? h("p.empty", "Loading your notes...") : null;
    }
    if (items.length === 0) {
      return h(
        "div.empty-state",
        h("h2", "Nothing waiting"),
        h(
          "p",
          "When someone leaves a note on one of your videos, it shows up here, and you get a notification.",
        ),
        h("p.hint", "Notes you resolve, and notes you wrote yourself, aren't listed."),
      );
    }
    return h("div.list", items.map(card));
  }

  function draw() {
    if (disposed) return;
    clear(view);
    const items = state.inbox.items;
    append(view, [
      h(
        "header.head",
        h("div", h("p.eyebrow", "Comment inbox"), h("h1.display", "Inbox")),
        h(
          "div.head-actions",
          items ? h("span.mono.muted", plural(items.length, "open note", "open notes")) : null,
          h(
            "button.btn.link",
            { onclick: refresh, disabled: loading },
            loading ? "Refreshing..." : "Refresh",
          ),
        ),
      ),
      banner(),
      h("div.scroll", body()),
    ]);
  }

  const off = on("inbox", () => {
    if (!disposed) draw();
  });

  draw();
  refresh();

  return () => {
    disposed = true;
    off();
    view.remove();
  };
}
