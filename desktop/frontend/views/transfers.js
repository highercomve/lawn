// Every upload and download, running and finished, with per-file and total
// progress. Rows are updated in place while bytes move, so a busy transfer
// never rebuilds the list.

import { h, clear, append, formatBytes, percent, bar, setBar, plural } from "../dom.js";
import { cmd, errorText } from "../bridge.js";
import { state, on, emit } from "../state.js";

const STATUS_TEXT = {
  queued: "Waiting",
  running: "Transferring",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};
const KIND_TEXT = { upload: "Upload", download: "Download", video: "Cut" };

function isLive(view) {
  return view.status === "queued" || view.status === "running";
}

function metaText(v) {
  const bits = [];
  if (v.total > 0) bits.push(`${formatBytes(v.loaded)} of ${formatBytes(v.total)}`);
  if (v.filesTotal > 0) {
    const unit = v.kind === "video" ? "parts" : v.filesTotal === 1 ? "file" : "files";
    bits.push(`${v.filesDone} of ${v.filesTotal} ${unit}`);
  }
  if (v.filesFailed > 0) bits.push(`${v.filesFailed} failed`);
  if (v.total > 0 && v.status !== "queued") bits.push(`${percent(v.loaded, v.total)}%`);
  return bits.join("  ·  ");
}

export function mountTransfers(root) {
  let disposed = false;
  let notice = null;
  const rows = new Map(); // id -> { el, sig, bar, meta, active }
  const view = h("div.view.transfers");
  const list = h("div.list");
  const head = h("header.head");
  root.append(view);
  view.append(head, h("div.scroll", list));

  function signature(v) {
    return [v.status, v.message, v.errors.length, v.canRetry, v.label, v.destination].join("|");
  }

  async function run(name, args, after) {
    notice = null;
    try {
      await cmd(name, args);
      if (after) await after();
    } catch (error) {
      notice = errorText(error);
      drawHead();
    }
  }

  function activeList(v) {
    return v.active.map((a) => {
      const b = bar(percent(a.loaded, a.total), "thin");
      return h(
        "div.file-line",
        h("span.mono.file-name", a.name),
        h("span.mono.muted", formatBytes(a.loaded) + " / " + formatBytes(a.total)),
        b,
      );
    });
  }

  function buildRow(v) {
    const live = isLive(v);
    const meter = live ? bar(percent(v.loaded, v.total), "") : null;
    const showMeta = live || !v.message;
    const meta = showMeta ? h("p.mono.job-meta", metaText(v)) : null;
    const active = h("div.job-active", activeList(v));
    const buttons = [];
    if (live)
      buttons.push(
        h("button.btn", { onclick: () => run("transfer_cancel", { id: v.id }) }, "Cancel"),
      );
    if (v.canRetry)
      buttons.push(
        h("button.btn.primary", { onclick: () => run("transfer_retry", { id: v.id }) }, "Retry"),
      );
    if (v.kind === "download" && v.status === "done" && v.destination) {
      buttons.push(
        h(
          "button.btn.link",
          { onclick: () => run("transfer_reveal", { id: v.id }) },
          "Show in folder",
        ),
      );
    }
    const shown = v.errors.slice(0, 5);
    const el = h(
      "article.job." + v.status,
      h(
        "div.job-top",
        h("span.tag", KIND_TEXT[v.kind] || v.kind),
        h("span.job-label", v.label),
        h("span.spacer"),
        h("span.mono.job-status", STATUS_TEXT[v.status] || v.status),
      ),
      meter,
      meta,
      active,
      v.message
        ? h("p.job-message" + (v.status === "failed" ? ".error-text" : ""), v.message)
        : null,
      shown.length
        ? h(
            "ul.job-errors",
            shown.map((e) => h("li", e)),
            v.errors.length > shown.length
              ? h(
                  "li.muted",
                  `and ${plural(v.errors.length - shown.length, "more problem", "more problems")}`,
                )
              : null,
          )
        : null,
      buttons.length ? h("div.actions", buttons) : null,
    );
    return { el, sig: signature(v), bar: meter, meta, active };
  }

  function drawHead() {
    clear(head);
    const all = [...state.transfers.values()];
    const live = all.filter(isLive).length;
    const finished = all.length - live;
    append(head, [
      h("div", h("p.eyebrow", "Uploads and downloads"), h("h1.display", "Transfers")),
      h(
        "div.head-actions",
        h("span.mono.muted", live > 0 ? `${live} running` : ""),
        finished > 0
          ? h(
              "button.btn.link",
              {
                onclick: () =>
                  run("transfer_clear", undefined, async () => {
                    state.transfers.clear();
                    for (const t of await cmd("transfer_list")) state.transfers.set(t.id, t);
                    emit("transfer");
                    drawAll();
                  }),
              },
              "Clear finished",
            )
          : null,
      ),
      notice ? h("div.notice.error", h("p", notice)) : null,
    ]);
  }

  function drawAll() {
    if (disposed) return;
    drawHead();
    clear(list);
    rows.clear();
    const all = [...state.transfers.values()].sort((a, b) => b.id - a.id);
    if (all.length === 0) {
      list.append(
        h(
          "div.empty-state",
          h("h2", "No transfers yet"),
          h(
            "p",
            "Uploads and downloads you start from a project drive appear here, with their progress. You can leave this screen while they run.",
          ),
        ),
      );
      return;
    }
    for (const v of all) {
      const row = buildRow(v);
      rows.set(v.id, row);
      list.append(row.el);
    }
  }

  function patch(v) {
    if (disposed) return;
    const row = rows.get(v.id);
    if (!row) return drawAll();
    if (row.sig !== signature(v)) {
      const fresh = buildRow(v);
      row.el.replaceWith(fresh.el);
      rows.set(v.id, fresh);
      return drawHead();
    }
    if (row.bar) setBar(row.bar, percent(v.loaded, v.total));
    if (row.meta) row.meta.textContent = metaText(v);
    row.active.replaceChildren(...activeList(v));
  }

  const off = on("transfer", (v) => (v ? patch(v) : drawAll()));
  drawAll();

  return () => {
    disposed = true;
    off();
    view.remove();
  };
}
