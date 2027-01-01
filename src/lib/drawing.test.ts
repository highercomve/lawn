import assert from "node:assert/strict";
import test from "node:test";
import { addStroke, extendStroke, fitPicture, startStroke, strokePath } from "./drawing";

test("a pen line grows, an arrow only moves its end, and both stay on the picture", () => {
  let pen = startStroke("pen", "red", 0.1, 0.1);
  pen = extendStroke(pen, 0.101, 0.1); // Too close to matter.
  pen = extendStroke(pen, 1.4, -3);
  assert.deepEqual(pen.points, [0.1, 0.1, 0.1, 0.1, 1, 0]);
  let arrow = startStroke("arrow", "red", 0.5, 0.5);
  arrow = extendStroke(extendStroke(arrow, 0.6, 0.6), 0.7, 0.12345);
  assert.deepEqual(arrow.points, [0.5, 0.5, 0.7, 0.123]);
});

test("a tap with the box or arrow leaves nothing; with the pen, a dot", () => {
  assert.equal(addStroke([], startStroke("box", "red", 0.5, 0.5)).length, 0);
  assert.equal(addStroke([], startStroke("pen", "red", 0.5, 0.5)).length, 1);
});

test("a very long line is thinned to fit, and keeps both ends", () => {
  const points = Array.from({ length: 3000 }, (_, i) => [(i % 1000) / 1000, 0.5]).flat();
  const [stroke] = addStroke([], { tool: "pen", color: "red", points });
  assert.ok(stroke.points.length <= 2000);
  assert.deepEqual(stroke.points.slice(0, 2), points.slice(0, 2));
  assert.deepEqual(stroke.points.slice(-2), points.slice(-2));
  const full = Array.from({ length: 40 }, () => startStroke("pen", "red", 0.5, 0.5));
  assert.equal(addStroke(full, startStroke("pen", "red", 0.1, 0.1)).length, 40);
});

test("the drawing covers the picture, not the black bars around it", () => {
  assert.deepEqual(fitPicture({ width: 960, height: 960 }, { width: 1920, height: 1080 }), {
    left: 0,
    top: 210,
    width: 960,
    height: 540,
  });
  assert.deepEqual(fitPicture({ width: 400, height: 100 }, { width: 100, height: 100 }), {
    left: 150,
    top: 0,
    width: 100,
    height: 100,
  });
  assert.equal(fitPicture({ width: 400, height: 100 }, { width: 0, height: 0 }), null);
});

test("paths", () => {
  const points = [0.1, 0.1, 0.5, 0.5];
  assert.equal(strokePath({ tool: "pen", color: "red", points }, 100, 50), "M10 5L50 25");
  assert.equal(
    strokePath({ tool: "box", color: "red", points }, 100, 50),
    "M10 5L50 5L50 25L10 25Z",
  );
  assert.match(
    strokePath({ tool: "arrow", color: "red", points }, 100, 50),
    /^M10 5L50 25M.+L50 25L/,
  );
});
