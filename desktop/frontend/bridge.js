// The page's only way out: commands in src/main.zig. The renderer has no
// fetch, so even a plain listing is a command.

const oriel = window.oriel;

/** Text for a person from whatever a rejected command threw. */
export function errorText(error) {
  if (!error) return "Something went wrong. Try again.";
  const text = typeof error === "string" ? error : error.message || String(error);
  // Oriel's own error names (a command that isn't there, a bad argument).
  if (/^(UnknownCommand|MissingField|UnexpectedToken|InvalidCharacter|Forbidden)$/.test(text)) {
    return `The app and its page don't match (${text}). Reinstall the app.`;
  }
  return text;
}

export async function cmd(name, args) {
  try {
    return await oriel.invoke(name, args === undefined ? null : args);
  } catch (error) {
    const wrapped = new Error(errorText(error));
    wrapped.original = error;
    throw wrapped;
  }
}

/** A cutroom function from the allowed list in src/api.zig. */
export function convex(path, args) {
  return cmd("convex_call", { path, args: args === undefined ? {} : args });
}

export function listen(event, callback) {
  return oriel.listen(event, callback);
}

export async function openInBrowser(url) {
  return cmd("open_in_browser", { url });
}

/** Where a dropped file lives, or null when the platform can't say. */
export async function droppedPath(file) {
  try {
    return await oriel.drop.path(file);
  } catch (_) {
    return null;
  }
}
