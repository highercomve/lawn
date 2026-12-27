import assert from "node:assert/strict";
import test from "node:test";
import { getCommentMarkers } from "./commentMarkers";

test("each comment is followed by its replies", () => {
  const marker = (_id: string, timestampSeconds: number) => ({
    _id,
    timestampSeconds,
    resolved: false,
  });

  assert.deepEqual(
    getCommentMarkers([
      { ...marker("a", 1), replies: [marker("a1", 1), marker("a2", 2)] },
      { ...marker("b", 5), replies: [] },
    ]),
    [marker("a", 1), marker("a1", 1), marker("a2", 2), marker("b", 5)],
  );
  assert.deepEqual(getCommentMarkers(undefined), []);
});
