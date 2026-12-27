import { expect, test, type Page } from "@playwright/test";
import type { Fake } from "./stubs/fake";

declare const window: Window & { fake: Fake };

const PAGES: Array<{ name: string; session: string; next: Record<string, string> }> = [
  { name: "video", session: "videoActions:getPlaybackSession", next: { videoId: "v2" } },
  { name: "watch", session: "videoActions:getPublicPlaybackSession", next: { publicId: "v2" } },
  { name: "share", session: "videoActions:getSharedPlaybackSession", next: { token: "other" } },
];

const count = (page: Page, name: string) => page.evaluate((n) => window.fake.count(n), name);
const composer = (page: Page) => page.locator("textarea").first();
/** The time a note would get, as the composer shows it. */
const noteTime = async (page: Page) => {
  const placeholder = await composer(page).getAttribute("placeholder");
  const text = placeholder?.startsWith("Comment at")
    ? placeholder
    : await page.locator("form", { has: composer(page) }).innerText();
  return /Comment at\s+([\d:.]+\d)/.exec(text)?.[1];
};

async function loaded(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.querySelector("video")?.readyState ?? 0))
    .toBeGreaterThanOrEqual(2);
}
async function open(page: Page, query: string) {
  await page.goto(`/pages.html?page=${query}`);
}
async function seek(page: Page, time: number) {
  await page.locator("video").evaluate((video: HTMLVideoElement, to) => {
    video.currentTime = to;
  }, time);
  await expect.poll(() => noteTime(page)).toMatch(new RegExp(`^0?0:0?${time}`));
}
const breakStream = (page: Page) =>
  page.locator("video").evaluate((video) => void video.dispatchEvent(new Event("error")));

for (const { name, session, next } of PAGES) {
  test(`${name}: another video starts with its own time for a note`, async ({ page }) => {
    await open(page, name);
    await loaded(page);
    const start = await noteTime(page);
    await seek(page, 8);

    await page.evaluate((params) => {
      window.fake.params = { ...window.fake.params, ...params };
      window.fake.refresh();
    }, next);
    await expect.poll(() => count(page, session)).toBe(2);
    await loaded(page);
    expect(await noteTime(page)).toBe(start);
  });

  test(`${name}: a stream that expires is repaired once, at the same time`, async ({ page }) => {
    await open(page, name);
    await loaded(page);
    await seek(page, 8);
    const time = await noteTime(page);

    await page.evaluate(() => {
      const seen = new Set<string>();
      const look = () => {
        const label =
          document.querySelector("textarea")!.placeholder +
          document.querySelector("form")!.innerText;
        const match = /Comment at\s+([\d:.]+\d)/.exec(label);
        if (match) seen.add(match[1]);
        requestAnimationFrame(look);
      };
      look();
      Object.assign(window, { seenTimes: seen });
    });
    await breakStream(page);
    await expect.poll(() => count(page, session)).toBe(2);
    await loaded(page);
    await expect
      .poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.currentTime))
      .toBe(8);
    await page.waitForTimeout(200);
    const seen = await page.evaluate(() => [
      ...(window as unknown as { seenTimes: Set<string> }).seenTimes,
    ]);
    expect(seen).toEqual([time]);

    // It fails again at once, so asking for more sessions wouldn't help.
    await breakStream(page);
    await expect(page.getByRole("button", { name: /^Retry/ }).first()).toBeVisible();
    expect(await count(page, session)).toBe(2);
  });

  test(`${name}: Retry loads a stream that failed at first`, async ({ page }) => {
    await open(page, `${name}&fails=${session}`);
    const retry = page.getByRole("button", { name: /^Retry/ }).first();
    await expect(retry).toBeVisible();
    await page.evaluate((action) => {
      window.fake.actions[action] = () => ({ url: "/sample.mp4", posterUrl: "" });
    }, session);
    await retry.click();
    await loaded(page);
  });
}

for (const { name, action } of [
  { name: "video", action: "comments:create" },
  { name: "watch", action: "comments:createForPublic" },
  { name: "share", action: "comments:createForShareGrant" },
]) {
  test(`${name}: a note that isn't accepted says why and keeps its text`, async ({ page }) => {
    await open(page, name);
    await loaded(page);
    const send = page.locator("form button[type=submit]").first();
    await composer(page).fill("Swap this shot");

    await page.evaluate((n) => window.fake.fail(n, "Wait a minute."), action);
    await send.click();
    await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
    await expect(composer(page)).toHaveValue("Swap this shot");

    await page.evaluate((n) => window.fake.fail(n), action);
    await send.click();
    await expect(page.getByRole("alert")).toHaveText("Couldn't post your comment. Try again.");
    await expect(composer(page)).toHaveValue("Swap this shot");
  });
}

test("a second marker stays lit for its own three seconds", async ({ page }) => {
  await open(page, "video");
  await loaded(page);
  const markers = page.getByRole("button", { name: /^Jump to comment/ });
  const lit = page.locator("aside .group", { hasText: "Note 2" });
  await markers.nth(0).click();
  await page.waitForTimeout(2_000);
  await markers.nth(2).click();
  await page.waitForTimeout(1_500);
  await expect(lit).toHaveClass(/bg-\[#2d5a2d\]\/10/);
  await expect(lit).not.toHaveClass(/bg-\[#2d5a2d\]\/10/, { timeout: 3_000 });
});

const ISSUE = "shareLinks:issueAccessGrant";
const POST = "comments:createForShareGrant";

test("share: a grant that ran out is replaced once before posting, without stopping the video", async ({
  page,
}) => {
  await open(page, "share");
  await loaded(page);
  await seek(page, 8);
  await composer(page).fill("Swap this shot");
  const element = await page.locator("video").elementHandle();
  await page.evaluate(() => {
    const current = window.fake.queries["videos:getByShareGrant"];
    const later = Date.now() + 60_000;
    window.fake.queries["videos:getByShareGrant"] = (args) => ({
      ...(current(args) as object),
      grantExpiresAt: args.grantToken === "grant-1" ? 0 : later,
    });
    window.fake.refresh();
  });

  await page.getByRole("button", { name: "Post comment" }).click();
  await expect(composer(page)).toHaveValue("");
  expect(await count(page, ISSUE)).toBe(2);
  const posted = await page.evaluate(
    (name) => window.fake.calls.find((call) => call.name === name)?.args,
    POST,
  );
  expect(posted).toMatchObject({ grantToken: "grant-2", timestampSeconds: 8 });
  expect(await element!.evaluate((video) => video.isConnected)).toBe(true);
});

const endGrants = (page: Page, working: string[]) =>
  page.evaluate((tokens) => {
    const current = window.fake.queries["videos:getByShareGrant"];
    window.fake.queries["videos:getByShareGrant"] = (args) =>
      tokens.includes(String(args.grantToken)) ? current(args) : null;
    window.fake.refresh();
  }, working);

test("share: an ended grant is replaced by itself, and the note stays", async ({ page }) => {
  await open(page, "share");
  await loaded(page);
  await composer(page).fill("Swap this shot");
  const element = await page.locator("video").elementHandle();

  await endGrants(page, ["grant-2"]);
  await expect.poll(() => count(page, ISSUE)).toBe(2);
  await expect(composer(page)).toHaveValue("Swap this shot");
  expect(await element!.evaluate((video) => video.isConnected)).toBe(true);

  // A new grant that shows nothing either isn't replaced again.
  await page.evaluate(() => {
    window.fake.queries["videos:getByShareGrant"] = () => null;
    window.fake.refresh();
  });
  await expect(page.getByText("Video not available")).toBeVisible();
  expect(await count(page, ISSUE)).toBe(3);
});

test("share: a link with a password asks for it again and goes on where it was", async ({
  page,
}) => {
  await open(page, "share");
  await loaded(page);
  await seek(page, 8);
  await composer(page).fill("Swap this shot");
  await page.evaluate(() => {
    window.fake.queries["shareLinks:getByToken"] = () => ({ status: "requiresPassword" });
  });
  await endGrants(page, ["grant-2"]);

  await page.getByPlaceholder("Enter password").fill("secret");
  expect(await count(page, ISSUE)).toBe(1);
  await page.getByRole("button", { name: "View video" }).click();
  await loaded(page);
  await expect(composer(page)).toHaveValue("Swap this shot");
  await expect.poll(() => noteTime(page)).toMatch(/^0?0:08/);
});

const COMPLETE = "videoActions:markUploadComplete";
const GIVE_UP = ["videoActions:markUploadFailed", "videoActions:abortVideoUpload"];

async function uploadFailingWith(page: Page, data?: { code: string; message: string }) {
  await page.route("**/stored", (route) => route.fulfill({ status: 200 }));
  await open(page, "upload");
  await page.evaluate(({ name, error }) => window.fake.fail(name, error), {
    name: COMPLETE,
    error: data,
  });
  await page
    .getByLabel("File", { exact: true })
    .setInputFiles({ name: "cut.mp4", mimeType: "video/mp4", buffer: Buffer.from("video") });
}
const givenUp = async (page: Page) =>
  (await Promise.all(GIVE_UP.map((name) => count(page, name)))).reduce((sum, n) => sum + n, 0);

test("upload: a passing error after the file is stored never removes it", async ({ page }) => {
  await uploadFailingWith(page);
  const retry = page.getByRole("button", { name: "Retry processing" });
  await expect(retry).toBeVisible();
  await page.evaluate((name) => {
    window.fake.actions[name] = () => ({ success: true });
  }, COMPLETE);
  await retry.click();
  await expect(page.getByText("Upload complete.")).toBeVisible();
  expect(await givenUp(page)).toBe(0);
});

for (const code of ["UPLOAD_REJECTED", "UPLOAD_SUPERSEDED"]) {
  test(`upload: ${code} shows the server's reason and leaves the server alone`, async ({
    page,
  }) => {
    await uploadFailingWith(page, { code, message: "The server's reason." });
    await expect(page.getByText("The server's reason.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry processing" })).toHaveCount(0);
    await page.getByRole("button", { name: "Dismiss cut.mp4" }).click();
    await expect(page.getByText("The server's reason.")).toHaveCount(0);
    expect(await givenUp(page)).toBe(0);
  });
}

const INITIATE = "videoActions:initiateVideoUpload";
const ABORT = "videoActions:abortVideoUpload";
const pickFile = (page: Page, buffer = Buffer.from("video")) =>
  page
    .getByLabel("File", { exact: true })
    .setInputFiles({ name: "cut.mp4", mimeType: "video/mp4", buffer });
const argsOf = (page: Page, name: string) =>
  page.evaluate(
    (n) => window.fake.calls.filter((call) => call.name === n).map((call) => call.args),
    name,
  );

test("upload: cancelling after another upload took its place names the old one", async ({
  page,
}) => {
  await page.route("**/stored", () => {}); // The file is still being sent.
  await open(page, "upload");
  const sending = page.waitForRequest("**/stored");
  await pickFile(page);
  await sending;
  await page.evaluate((name) => {
    window.fake.actions[name] = () => ({ strategy: "single", url: "/stored", key: "newer" });
  }, INITIATE);

  await page.getByRole("button", { name: "Cancel upload of cut.mp4" }).click();
  // Once at the click and once when the upload itself has stopped.
  await expect.poll(() => count(page, ABORT)).toBe(2);
  const named = { videoId: "new-video", s3Key: "key" };
  expect(await argsOf(page, ABORT)).toEqual([named, named]);
});

test("upload: a file that can't be stored is given up by its key", async ({ page }) => {
  await page.route("**/stored", (route) => route.fulfill({ status: 500 }));
  await open(page, "upload");
  await pickFile(page);
  await expect
    .poll(() => argsOf(page, "videoActions:markUploadFailed"))
    .toEqual([{ videoId: "new-video", s3Key: "key" }]);
});

test("upload: Retry processing is about the file the video has now", async ({ page }) => {
  await uploadFailingWith(page);
  await page.getByRole("button", { name: "Retry processing" }).click();
  await expect.poll(() => count(page, COMPLETE)).toBe(2);
  const [first, retried] = await argsOf(page, COMPLETE);
  expect(first.s3Key).toBe("key");
  expect(retried.s3Key).toBeUndefined();
});

test("upload: cancelling a resumed upload before the server answers names the earlier one", async ({
  page,
}) => {
  await page.route("**/part", (route) => route.fulfill({ status: 400 }));
  await open(page, "upload");
  await page.evaluate((name) => {
    window.fake.queries["videos:get"] = () => ({ status: "uploading" });
    window.fake.actions["videoActions:signUploadParts"] = () => ({
      parts: [{ partNumber: 1, url: "/part" }],
    });
    window.fake.actions[name] = () => ({
      strategy: "multipart",
      key: "earlier",
      uploadId: "upload",
      partSizeBytes: 5,
      partCount: 1,
      uploadedParts: [],
    });
  }, INITIATE);
  await pickFile(page);
  await expect(page.getByText("Add the same file again to continue.")).toBeVisible();
  await page.getByRole("button", { name: "Dismiss cut.mp4" }).click();
  await page.evaluate((name) => {
    window.fake.actions[name] = () => new Promise(() => {});
  }, INITIATE);

  await pickFile(page);
  await expect.poll(() => count(page, INITIATE)).toBe(2);
  await page.getByRole("button", { name: "Cancel upload of cut.mp4" }).click();
  await expect
    .poll(() => argsOf(page, ABORT))
    .toEqual([{ videoId: "new-video", s3Key: "earlier" }]);
});

test("a stream whose player can't load leaves the source that replaced it alone", async ({
  page,
}) => {
  let failLoading = () => {};
  const held = new Promise<void>((resolve) => {
    failLoading = resolve;
  });
  await page.route(/hls[^/]*\.js/, async (route) => {
    await held;
    await route.abort();
  });
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      Object.assign(window.fake.actions, {
        "videoActions:getPlaybackSession": () => ({ url: "/stream.m3u8", posterUrl: "" }),
        "videoActions:getOriginalPlaybackUrl": () => ({ url: "/sample.mp4" }),
      });
    });
  });
  const requested = page.waitForRequest(/hls[^/]*\.js/);
  await open(page, "video");
  await requested;
  await page.getByRole("button", { name: /Quality/ }).click();
  await page.getByRole("button", { name: "Original", exact: true }).click();
  await loaded(page);

  const failed = page.waitForEvent("requestfailed");
  failLoading();
  await failed;
  await page.waitForTimeout(200);
  expect(await page.locator("video").evaluate((video: HTMLVideoElement) => video.src)).toMatch(
    /sample\.mp4$/,
  );
});
