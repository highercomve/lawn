// Small DOM and formatting helpers. Server text is only ever put in with
// textContent, never innerHTML, so a name can't inject markup.

/** h("div.card#id", { onclick, title }, child, "text", ...) */
export function h(spec, props, ...children) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec);
  const el = document.createElement((m && m[1]) || "div");
  for (const part of ((m && m[2]) || "").match(/[.#][\w-]+/g) || []) {
    if (part[0] === "#") el.id = part.slice(1);
    else el.classList.add(part.slice(1));
  }
  if (props && typeof props === "object" && !(props instanceof Node) && !Array.isArray(props)) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith("on") && typeof value === "function")
        el.addEventListener(key.slice(2), value);
      else if (key === "text") el.textContent = value;
      else if (key === "style") el.setAttribute("style", value);
      else if (value === true) el.setAttribute(key, "");
      else el.setAttribute(key, String(value));
    }
  } else if (props !== undefined && props !== null) {
    children.unshift(props);
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** "1.5 GB" (decimal units, as storage providers and file managers show them). */
export function formatBytes(bytes) {
  let value = Number(bytes) || 0;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return unit === 0
    ? `${Math.round(value)} B`
    : `${value.toFixed(value >= 100 ? 0 : 1)} ${UNITS[unit]}`;
}

/** m:ss, minutes not wrapping at 60. */
export function timecode(seconds) {
  const whole = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** "3 min ago", "2 h ago", "5 Dec". */
export function timeAgo(ms, now = Date.now()) {
  const diff = Math.max(0, now - ms);
  const minute = 60 * 1000;
  if (diff < minute) return "just now";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} min ago`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} h ago`;
  const d = new Date(ms);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${d.getDate()} ${months[d.getMonth()]}`;
}

export function percent(loaded, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((loaded / total) * 100)));
}

/** A bar with a 2px border and a green fill; `value` is 0 to 100. */
export function bar(value, className = "") {
  const fill = h("div.bar-fill");
  fill.setAttribute("style", `width: ${value}%`);
  return h("div.bar" + (className ? "." + className : ""), fill);
}

export function setBar(barEl, value) {
  const fill = barEl.firstChild;
  if (fill) fill.setAttribute("style", `width: ${value}%`);
}

export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
