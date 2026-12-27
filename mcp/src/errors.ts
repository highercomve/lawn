/** An error whose message is meant for the model: say what happened and what to do next. */
export class ToolError extends Error {
  override name = "ToolError";
}

/** Too much work is waiting already, so trying something else now can't help either. */
export class BusyError extends ToolError {
  override name = "BusyError";
}

/** The API key was rejected (unknown, revoked, or the token it got is no longer valid). */
export class AuthError extends Error {
  override name = "AuthError";
}

/** Convex ran the function and it threw. `data` is set for ConvexError. */
export class ConvexFunctionError extends Error {
  override name = "ConvexFunctionError";
  constructor(
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** cutroom could not be reached or answered in an unexpected way. */
export class UpstreamError extends Error {
  override name = "UpstreamError";
}

const KEY_HELP = "Create a new key in cutroom under Settings > API keys and reconnect with it.";

/** The line Convex wrote for the error: "Uncaught Error: Not a team member" → "Not a team member". */
function convexErrorLine(message: string) {
  const uncaught = /Uncaught (?:Convex)?Error: ([^\n]+)/.exec(message);
  if (uncaught?.[1]) return uncaught[1].trim();
  const lines = message
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("[Request ID"));
  return (lines[0] ?? message).trim();
}

function mapFunctionError(error: ConvexFunctionError) {
  const text = typeof error.data === "string" ? error.data : convexErrorLine(error.message);

  if (/read-only|isn't available to them/i.test(text)) {
    return "This API key is read-only, and that action needs a write scope that isn't available yet.";
  }
  if (/Not a team member/i.test(text)) {
    return "You don't have access to that. Your key can only see teams you belong to. Use list_projects to see what you can open.";
  }
  if (/Requires (member|admin|owner) role/i.test(text)) {
    return `Your role on that team doesn't allow this (${text}).`;
  }
  if (/(Video|Project|Comment) not found|not found/i.test(text)) {
    return `${text}. Check the id with list_projects or list_videos.`;
  }
  if (/Value does not match validator|Expected ID for table/i.test(error.message)) {
    return "That id isn't valid. Copy ids exactly as list_projects, list_videos or list_comments returned them.";
  }
  if (/Not authenticated/i.test(text)) {
    return `cutroom didn't recognise this API key. ${KEY_HELP}`;
  }
  if (/still (uploading|processing)|isn't ready|couldn't be processed|not ready/i.test(text)) {
    return `${text} Try again once the video is ready.`;
  }
  return `cutroom couldn't do that: ${text.slice(0, 300)}`;
}

/** Turns anything thrown while running a tool into a message the model can act on. */
export function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  if (error instanceof AuthError) {
    return new ToolError(`cutroom rejected this API key. ${KEY_HELP}`);
  }
  if (error instanceof ConvexFunctionError) return new ToolError(mapFunctionError(error));
  if (error instanceof UpstreamError) {
    return new ToolError(`${error.message} This is usually temporary: try again in a moment.`);
  }
  console.error(
    JSON.stringify({ level: "error", msg: "unexpected tool error", error: String(error) }),
  );
  return new ToolError(
    "Something went wrong inside the cutroom MCP server. Try again; if it persists, tell the cutroom admin.",
  );
}
