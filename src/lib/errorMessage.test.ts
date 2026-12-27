import assert from "node:assert/strict";
import test from "node:test";
import { ConvexError } from "convex/values";
import { getErrorMessage } from "./errorMessage";

test("the server's own sentence is shown, as text or with a code", () => {
  assert.equal(getErrorMessage(new ConvexError("Enter a comment."), "x"), "Enter a comment.");
  assert.equal(
    getErrorMessage(new ConvexError({ code: "UPLOAD_REJECTED", message: "Too large." }), "x"),
    "Too large.",
  );
});

test("internal errors never reach the person", () => {
  const internal = [
    new Error("[CONVEX M(comments:create)] [Request ID: 1] Server Error"),
    new TypeError("Cannot read properties of undefined"),
    new ConvexError({ code: "OTHER" }),
    new ConvexError(""),
    "text",
    undefined,
  ];
  for (const error of internal) {
    assert.equal(getErrorMessage(error, "Try again."), "Try again.");
  }
});
