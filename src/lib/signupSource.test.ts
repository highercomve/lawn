import assert from "node:assert/strict";
import { test } from "node:test";

import { channelKey, deviceKind, firstTouchFrom } from "./signupSource";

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

test("review links use a default ref and keep only the route in the landing path", () => {
  const share = firstTouchFrom("https://cutroom.devcrowd.it/share/private-token", "", 1);
  assert.equal(share.ref, "share-link");
  assert.equal(share.landingPath, "/share");

  const watch = firstTouchFrom("https://cutroom.devcrowd.it/watch/video-id/", "", 1);
  assert.equal(watch.ref, "watch-link");
  assert.equal(watch.landingPath, "/watch");
});

test("the key of a review link is left out however the address is written", () => {
  const touch = firstTouchFrom("https://cutroom.devcrowd.it/ReView/private-token", "", 1);
  assert.equal(touch.ref, "review-link");
  assert.equal(touch.landingPath, "/review");
});

test("an explicit ref takes precedence on review links", () => {
  for (const route of ["share", "watch"]) {
    const touch = firstTouchFrom(`https://cutroom.devcrowd.it/${route}/link-id?ref=partner`, "", 1);
    assert.equal(touch.ref, "partner");
    assert.equal(touch.landingPath, `/${route}`);
  }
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

test("channel key prefers ref, then utm, then the referring site, then direct + first segment", () => {
  assert.equal(
    channelKey({ ref: "Instagram-DM", utmSource: "x", referrer: "a.com/b" }),
    "ref:instagram-dm",
  );
  assert.equal(channelKey({ utmSource: "News Letter" }), "utm:news-letter");
  assert.equal(channelKey({ referrer: "www.google.com/search" }), "site:google.com");
  assert.equal(channelKey({ landingPath: "/es" }), "direct:/es");
  assert.equal(channelKey({ landingPath: "/guides/video-approval-workflow" }), "direct:/guides");
  assert.equal(channelKey({ landingPath: "/" }), "direct:/");
  assert.equal(channelKey({}), "direct:/");
});

test("channel key for review links comes from their default ref", () => {
  const touch = firstTouchFrom("https://cutroom.devcrowd.it/share/abc", "", 1);
  assert.equal(channelKey(touch), "ref:share-link");
});

test("channel key keeps only safe characters and stays short", () => {
  const key = channelKey({ ref: `<script>${"x".repeat(200)}` });
  assert.match(key, /^ref:[a-z0-9._/-]{1,80}$/);
});
