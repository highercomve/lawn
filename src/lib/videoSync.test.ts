import assert from "node:assert/strict";
import test from "node:test";
import { followCorrection, holdAt } from "./videoSync";

test("small drift changes the speed a little, in the right direction", () => {
  assert.deepEqual(followCorrection(10, 10.03, 1), { rate: 1 });
  const behind = followCorrection(10, 9.9, 1);
  assert.ok(behind.rate > 1 && behind.rate <= 1.08 && !("seekTo" in behind));
  const ahead = followCorrection(10, 10.3, 2);
  assert.ok(ahead.rate < 2 && ahead.rate >= 2 * 0.92);
});

test("only a large drift jumps", () => {
  assert.deepEqual(followCorrection(10, 9, 1), { rate: 1, seekTo: 10 });
});

test("drift is corrected without swinging", () => {
  let follower = 9.7;
  let leader = 10;
  for (let i = 0; i < 400; i++) {
    const { rate } = followCorrection(leader, follower, 1);
    leader += 0.05;
    follower += 0.05 * rate;
    assert.ok(follower <= leader + 0.001);
  }
  assert.ok(leader - follower <= 0.041);
});

test("a shorter cut stays on its last frame", () => {
  assert.equal(holdAt(5, 20), 5);
  assert.equal(holdAt(30, 20), 19.99);
  assert.equal(holdAt(30, NaN), 0);
});
