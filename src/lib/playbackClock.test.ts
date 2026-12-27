import assert from "node:assert/strict";
import test from "node:test";
import { createPlaybackClock } from "./playbackClock";

test("the clock tells its listeners about a new time, and only a new one", () => {
  const clock = createPlaybackClock();
  const times: number[] = [];
  const unsubscribe = clock.subscribe(() => times.push(clock.get()));

  clock.set(1.5);
  clock.set(1.5);
  clock.set(2);
  unsubscribe();
  clock.set(3);

  assert.deepEqual(times, [1.5, 2]);
  assert.equal(clock.get(), 3);
});
