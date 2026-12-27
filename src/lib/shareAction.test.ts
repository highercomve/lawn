import assert from "node:assert/strict";
import test from "node:test";
import type { Id } from "@convex/_generated/dataModel";
import { getShareAction } from "./shareAction";

const video = { _id: "video_1" as Id<"videos">, publicId: "abc" };

test("a public video's watch link is copied, whoever shares it", () => {
  for (const canManageSharing of [true, false]) {
    assert.deepEqual(getShareAction({ ...video, visibility: "public" }, canManageSharing), {
      kind: "copy-public",
      path: "/watch/abc",
    });
  }
});

test("a private video opens the share dialog for members, never a link clients can't open", () => {
  assert.equal(getShareAction({ ...video, visibility: "private" }, true).kind, "open-dialog");
});

test("a viewer still copies the dashboard link of a private video", () => {
  assert.equal(getShareAction({ ...video, visibility: "private" }, false).kind, "copy-dashboard");
});
