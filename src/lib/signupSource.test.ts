import assert from "node:assert/strict";
import { test } from "node:test";

import { deviceKind, firstTouchFrom } from "./signupSource";

test("first touch keeps the campaign tags and the first page", () => {
  const touch = firstTouchFrom(
    "https://cutroom.devcrowd.it/tools/frameio-cost-calculator?ref=reddit&utm_source=newsletter&utm_campaign=dec",
    "https://www.reddit.com/r/editors/comments/abc",
    1000,
  );
  assert.equal(touch.ref, "reddit");
  assert.equal(touch.utmSource, "newsletter");
  assert.equal(touch.utmCampaign, "dec");
  assert.equal(touch.referrer, "www.reddit.com/r/editors/comments/abc");
  assert.equal(touch.landingPath, "/tools/frameio-cost-calculator");
  assert.equal(touch.firstVisitAt, 1000);
});

test("moving between our own pages isn't a referrer", () => {
  const touch = firstTouchFrom(
    "https://cutroom.devcrowd.it/pricing",
    "https://cutroom.devcrowd.it/",
    1,
  );
  assert.equal(touch.referrer, undefined);
  assert.equal(touch.ref, undefined);
});

test("phones and tablets count as mobile", () => {
  assert.equal(
    deviceKind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15"),
    "mobile",
  );
  assert.equal(
    deviceKind("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131"),
    "desktop",
  );
});
