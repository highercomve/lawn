import assert from "node:assert/strict";
import test from "node:test";
import {
  compareScenes,
  diffText,
  sceneAt,
  sceneSeconds,
  scriptSize,
  shownScene,
  storyboardTimeline,
} from "./scriptScenes";

const scene = (id: string, picture = "", sound = "") => ({ id, picture, sound });

test("neighbouring changes read as one phrase, and the rest stays", () => {
  assert.deepEqual(
    diffText("Voice: Every morning starts the same way.", "Voice: Some mornings are worth it."),
    [
      { kind: "same", text: "Voice: " },
      { kind: "removed", text: "Every morning starts the same way." },
      { kind: "added", text: "Some mornings are worth it." },
    ],
  );
  assert.deepEqual(diffText("A red car stops", "A blue car stops"), [
    { kind: "same", text: "A " },
    { kind: "removed", text: "red" },
    { kind: "added", text: "blue" },
    { kind: "same", text: " car stops" },
  ]);
  assert.deepEqual(diffText("", "New"), [{ kind: "added", text: "New" }]);
  assert.deepEqual(diffText("", ""), []);
});

test("both texts can be rebuilt from the changes, also for very long fields", () => {
  const long = (word: string) => Array.from({ length: 700 }, (_, i) => `${word}${i}`).join(" ");
  for (const [before, after] of [
    ["a b  c\nd", "a c d\ne"],
    [long("a"), long("b")],
  ]) {
    const parts = diffText(before, after);
    const join = (skip: string) => parts.flatMap((p) => (p.kind === skip ? [] : p.text)).join("");
    assert.deepEqual(join("added"), before);
    assert.deepEqual(join("removed"), after);
  }
});

test("scenes are matched by id, and removed ones stay in place", () => {
  const before = [scene("a", "1"), scene("b", "2"), scene("c", "3"), scene("d", "4")];
  const after = [scene("d", "4"), scene("a", "1"), scene("c", "changed"), scene("e", "5")];
  assert.deepEqual(
    compareScenes(before, after).map((item) => [item.scene.id, item.state, item.moved]),
    [
      ["d", "same", true],
      ["a", "same", false],
      ["b", "removed", false],
      ["c", "changed", false],
      ["e", "new", false],
    ],
  );
  const swapped = compareScenes([scene("a"), scene("b")], [scene("b"), scene("a")]);
  assert.equal(swapped.filter(({ moved }) => moved).length, 1);
  // Taking one out or adding one moves nothing.
  const shifted = compareScenes(before, [scene("n"), scene("b", "2"), scene("d", "4")]);
  assert.ok(shifted.every(({ moved }) => !moved));
});

test("one word changed in a long text marks only that word", () => {
  const words = Array.from({ length: 900 }, (_, i) => "w" + (i % 7));
  const parts = diffText(
    words.join(" "),
    words.map((word, i) => (i === 450 ? "NEW" : word)).join(" "),
  );
  assert.deepEqual(
    parts.map(({ kind }) => kind),
    ["same", "removed", "added", "same"],
  );
  assert.equal(parts[2].text, "NEW");
});

test("length comes from what is heard", () => {
  assert.deepEqual(sceneSeconds(scene("a", "A wide shot")), 3);
  assert.deepEqual(sceneSeconds(scene("a")), 0);
  assert.deepEqual(sceneSeconds(scene("a", "", Array(25).fill("word").join(" "))), 10);
  assert.deepEqual(
    scriptSize([scene("a", "", Array(160).fill("word").join(" "))]),
    "1 scene, about 1 min 4 s",
  );
});

test("the storyboard plays each scene for its own time", () => {
  const timeline = storyboardTimeline([
    { ...scene("a", "x"), seconds: 5 },
    scene("b"),
    { ...scene("c"), frameId: "picture only" },
    scene("d"),
  ]);
  assert.deepEqual(
    timeline.scenes.map(({ start, end }) => [start, end]),
    [
      [0, 5],
      [5, 5],
      [5, 8],
      [8, 8],
    ],
  );
  assert.deepEqual(
    [0, 4.9, 5, 7.9, 8, 99].map((time) => sceneAt(timeline, time)),
    [0, 0, 2, 2, 2, 2],
  );
  assert.deepEqual(
    [shownScene(timeline, 2, -1), shownScene(timeline, 0, 1), shownScene(timeline, 2, 1)],
    [0, 2, 2],
  );
  const [changed] = compareScenes([scene("a")], [{ ...scene("a"), seconds: 4 }]);
  assert.equal(changed.state, "changed");
});
