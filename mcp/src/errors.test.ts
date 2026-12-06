import { describe, expect, test } from "bun:test";
import { AuthError, ConvexFunctionError, ToolError, UpstreamError, toToolError } from "./errors";

describe("toToolError", () => {
  test("passes tool errors through", () => {
    const error = new ToolError("already clear");
    expect(toToolError(error)).toBe(error);
  });

  test("a rejected key says how to get a new one", () => {
    expect(toToolError(new AuthError("x")).message).toMatch(/Settings > API keys/);
  });

  test("no access explains what the key can see", () => {
    const message = toToolError(
      new ConvexFunctionError(
        "[Request ID: a] Server Error\nUncaught ConvexError: Not a team member",
        "Not a team member",
      ),
    ).message;
    expect(message).toMatch(/list_projects/);
    expect(message).not.toMatch(/Request ID/);
  });

  test("not found errors point to the listing tools", () => {
    const message = toToolError(
      new ConvexFunctionError(
        "[Request ID: a] Server Error\nUncaught Error: Video not found\n    at handler (x.ts:1)",
      ),
    ).message;
    expect(message).toBe("Video not found. Check the id with list_projects or list_videos.");
  });

  test("a malformed id is explained", () => {
    const message = toToolError(
      new ConvexFunctionError(
        'ArgumentValidationError: Value does not match validator.\nPath: .videoId\nValue: "abc"',
      ),
    ).message;
    expect(message).toMatch(/Copy ids exactly/);
  });

  test("the read-only refusal is explained", () => {
    const message = toToolError(
      new ConvexFunctionError(
        "x",
        "API keys are read-only. This function isn't available to them.",
      ),
    ).message;
    expect(message).toMatch(/read-only/);
    expect(message).toMatch(/write scope/);
  });

  test("a video that isn't ready says to retry later", () => {
    const message = toToolError(
      new ConvexFunctionError(
        "Uncaught Error: This video is still processing and isn't ready to download yet.",
      ),
    ).message;
    expect(message).toMatch(/Try again once the video is ready/);
  });

  test("unknown function errors are quoted briefly, without the stack", () => {
    const message = toToolError(
      new ConvexFunctionError(
        "[Request ID: a] Server Error\nUncaught Error: boom\n    at handler (x.ts:1)\n    at y",
      ),
    ).message;
    expect(message).toBe("cutroom couldn't do that: boom");
  });

  test("upstream problems are marked temporary", () => {
    expect(toToolError(new UpstreamError("Couldn't reach cutroom.")).message).toMatch(/try again/);
  });

  test("anything else is hidden behind a generic message", () => {
    const message = toToolError(new Error("secret internals")).message;
    expect(message).not.toContain("secret internals");
  });
});
