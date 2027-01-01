// Notes and drawings on their way while people go on: nothing written may be lost,
// or end up somewhere else.
import { expect, test, type Page } from "@playwright/test";
import type { Fake } from "./stubs/fake";

declare const window: Window & {
  fake: Fake;
  allVersions?: Fake["queries"][string];
  printed?: string;
};

const SEND = "comments:create";
const PHONE = { width: 390, height: 844 };
const video = (page: Page) => page.locator("video").first();
const sidebar = (page: Page) => page.locator("aside textarea").last();
const layer = (page: Page) => page.getByRole("application", { name: "Draw on the picture" });
const lines = (page: Page) => layer(page).locator("path").count();

async function open(page: Page, query: string) {
  await page.goto(`/pages.html?page=${query}`);
  if (["notes", "review", "script"].includes(query)) return;
  await expect
    .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState))
    .toBeGreaterThanOrEqual(2);
}
const hold = (page: Page, name: string) => page.evaluate((n) => window.fake.hold(n), name);
/** Two frames: what was going to change on screen has changed. */
const painted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
/** Ends the call that is held, and waits until the page has its answer. */
const settle = async (page: Page, error?: string) => {
  const waiting = await page.evaluate(() =>
    window.fake.calls.map(({ settled }) => settled).lastIndexOf(false),
  );
  expect(waiting).toBeGreaterThanOrEqual(0);
  await page.evaluate((e) => window.fake.settle(e), error);
  await expect.poll(() => page.evaluate((at) => window.fake.calls[at].settled, waiting)).toBe(true);
  await painted(page);
};
const sent = (page: Page, name: string) =>
  page.evaluate(
    (n) => window.fake.calls.filter((call) => call.name === n).map(({ args }) => args),
    name,
  );
const timeOf = (page: Page) =>
  video(page).evaluate((element: HTMLVideoElement) => element.currentTime);
async function seek(page: Page, time: number) {
  await video(page).evaluate((element: HTMLVideoElement, to) => {
    element.currentTime = to;
  }, time);
  await expect(sidebar(page)).toHaveAttribute("placeholder", new RegExp(`at 0?0:0?${time}`));
}
const goTo = (page: Page, videoId: string) =>
  page.evaluate((id) => {
    window.fake.params = { ...window.fake.params, videoId: id };
    window.fake.refresh();
  }, videoId);
async function draw(page: Page) {
  await layer(page).scrollIntoViewIfNeeded();
  const box = (await layer(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 4 });
  await page.mouse.up();
}

test("a comment stays with its cut when another one is opened while it is sent", async ({
  page,
}) => {
  await open(page, "video");
  await hold(page, SEND);
  await sidebar(page).fill("For the first cut");
  await sidebar(page).press("Enter");
  await goTo(page, "v2");
  await expect(sidebar(page)).toHaveValue("");
  await expect(sidebar(page)).toBeEditable();
  await page.getByRole("button", { name: "Draw on the picture" }).first().click();
  await draw(page);
  await sidebar(page).fill("For the second cut");

  await settle(page, "Wait a minute.");
  await expect(sidebar(page)).toHaveValue("For the second cut");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await lines(page)).toBeGreaterThan(0);

  page.on("dialog", (dialog) => void dialog.accept());
  await goTo(page, "v1");
  await expect(sidebar(page)).toHaveValue("For the first cut");
  await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
});

test("a comment that was sent doesn't clear what is drawn on the next cut", async ({ page }) => {
  await open(page, "video");
  await hold(page, SEND);
  await sidebar(page).fill("For the first cut");
  await sidebar(page).press("Enter");
  await goTo(page, "v2");
  await page.getByRole("button", { name: "Draw on the picture" }).first().click();
  await draw(page);
  const drawn = await lines(page);
  await settle(page);
  expect(await lines(page)).toBe(drawn);
  await goTo(page, "v1");
  await expect(sidebar(page)).toHaveValue("");
});

test("text and drawing can't change while they are sent, and survive a failure", async ({
  page,
}) => {
  await open(page, "video");
  await page.getByRole("button", { name: "Draw on the picture" }).first().click();
  await draw(page);
  const drawn = await lines(page);
  expect(drawn).toBeGreaterThan(0);
  await sidebar(page).fill("Swap this shot");
  await hold(page, SEND);
  await sidebar(page).press("Enter");

  await expect(sidebar(page)).not.toBeEditable();
  await draw(page);
  expect(await lines(page)).toBe(drawn);
  await expect(page.getByRole("button", { name: "Clear drawing" })).toBeDisabled();
  await sidebar(page).press("Enter");
  let asked = 0;
  page.on("dialog", (dialog) => {
    asked += 1;
    void dialog.accept();
  });
  const before = await timeOf(page);
  await page.locator("aside").getByRole("button", { name: /0:06/ }).first().click();
  await painted(page);
  expect(asked).toBe(0);
  expect(await timeOf(page)).toBe(before);
  expect(await lines(page)).toBe(drawn);

  await settle(page, "Wait a minute.");
  await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(sidebar(page)).toBeEditable();
  await expect(sidebar(page)).toHaveValue("Swap this shot");
  expect(await lines(page)).toBe(drawn);
  expect(await page.evaluate((name) => window.fake.count(name), SEND)).toBe(1);
});

test("phone: the discussion shows why a comment sent under the video failed", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, "video");
  const openDiscussion = async () => {
    await page.getByRole("button", { name: "More video actions" }).last().click();
    await page.getByRole("menuitem", { name: /Comments/ }).click();
  };
  const overlay = page.locator("div.fixed.inset-0");
  await openDiscussion();
  await overlay.locator("textarea").fill("Swap this");
  await overlay.getByRole("button", { name: "Draw on the picture" }).click();
  const inline = page.locator("textarea").last();
  await expect(inline).toHaveValue("Swap this");
  await draw(page);
  await inline.fill("Swap this shot");
  await hold(page, SEND);
  await inline.press("Enter");

  await openDiscussion();
  const text = overlay.locator("textarea").last();
  await expect(text).toHaveValue("Swap this shot");
  await expect(text).not.toBeEditable();
  await settle(page, "Wait a minute.");
  await expect(overlay.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(text).toBeEditable();

  await text.press("Enter");
  await settle(page);
  await expect(text).toHaveValue("");
  const calls = await sent(page, SEND);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ text: "Swap this shot", drawing: [{}] });
});

for (const drawn of [true, false]) {
  test(`a comment ${drawn ? "with a drawing" : "without a drawing"} that failed is sent again the same, after another cut`, async ({
    page,
  }) => {
    await open(page, "video");
    await seek(page, 8);
    if (drawn) {
      await page.getByRole("button", { name: "Draw on the picture" }).first().click();
      await draw(page);
    }
    const before = drawn ? await lines(page) : 0;
    await sidebar(page).fill("Swap this shot");
    await hold(page, SEND);
    await sidebar(page).press("Enter");
    await goTo(page, "v2");
    await expect(sidebar(page)).toHaveValue("");
    await expect(layer(page)).toHaveCount(0);

    // Back before it is settled: still on its way.
    await goTo(page, "v1");
    await expect(sidebar(page)).toHaveValue("Swap this shot");
    await expect(sidebar(page)).not.toBeEditable();
    await expect.poll(() => timeOf(page)).toBeCloseTo(8, 1);
    if (!drawn) {
      await expect(
        page.getByRole("button", { name: "Draw on the picture" }).first(),
      ).toBeDisabled();
    } else {
      await expect(page.getByRole("button", { name: "Clear drawing" })).toBeDisabled();
      await expect.poll(() => lines(page)).toBe(before);
    }
    await settle(page, "Wait a minute.");
    await expect(page.getByRole("alert")).toHaveText("Wait a minute.");

    await sidebar(page).press("Enter");
    await settle(page);
    await expect(sidebar(page)).toHaveValue("");
    await expect(layer(page)).toHaveCount(0);
    const [first, second] = await sent(page, SEND);
    expect(first).toMatchObject({ videoId: "v1", timestampSeconds: 8 });
    expect("drawing" in first).toBe(drawn);
    expect(second).toEqual(first);
  });
}

const SESSION = {
  video: "videoActions:getPlaybackSession",
  watch: "videoActions:getPublicPlaybackSession",
  share: "videoActions:getSharedPlaybackSession",
};
/** Keeps the next video from loading. */
const keepOut = (page: Page, name: string) =>
  page.evaluate((n) => {
    window.fake.actions[n] = () => new Promise(() => {});
  }, name);

test("a failed comment is sent again at its own time, before the video is there", async ({
  page,
}) => {
  await open(page, "video");
  await seek(page, 8);
  await sidebar(page).fill("Swap this shot");
  await hold(page, SEND);
  await sidebar(page).press("Enter");
  await goTo(page, "v2");
  await settle(page, "Wait a minute.");
  await keepOut(page, SESSION.video);
  await goTo(page, "v1");
  await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(video(page)).toHaveCount(0);
  await expect(sidebar(page)).toHaveAttribute("placeholder", /at 0?0:08/);

  await sidebar(page).press("Enter");
  await settle(page);
  await expect(sidebar(page)).toHaveValue("");
  const [first, second] = await sent(page, SEND);
  expect(first).toMatchObject({ timestampSeconds: 8 });
  expect(second).toEqual(first);
});

/** Gives the second and third note, at 0:06 and 0:10, a drawing. */
const addDrawings = (page: Page) =>
  page.evaluate(() => {
    const strokes = [{ tool: "box", color: "red", points: [0.2, 0.2, 0.6, 0.6] }];
    window.fake.queries["drawings:get"] = () => ({ strokes });
    for (const list of ["getThreaded", "getThreadedForPublic", "getThreadedForShareGrant"]) {
      const notes = window.fake.queries[`comments:${list}`]({}) as Array<object>;
      window.fake.queries[`comments:${list}`] = () =>
        notes.map((note, index) =>
          index === 1 || index === 2 ? { ...note, drawingId: `drawing-${index}` } : note,
        );
    }
    window.fake.refresh();
  });
const drawingOf = (page: Page, at: number) =>
  page.getByRole("button", { name: "Show the drawing" }).nth(at);
const shownDrawing = (page: Page) => page.getByRole("img", { name: "Drawing on the picture" });
/** Holds back the video file itself, so the player is there without knowing its length. */
async function holdFile(page: Page) {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route("**/sample.mp4*", async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

for (const name of ["video", "watch", "share"] as const) {
  test(`${name}: a drawing chosen before the video is there opens on its frame`, async ({
    page,
  }) => {
    await page.goto(`/pages.html?page=${name}&slow=${SESSION[name]}`);
    await addDrawings(page);
    await expect(video(page)).toHaveCount(0);
    await drawingOf(page, 0).click();
    await settle(page);
    await expect.poll(() => timeOf(page)).toBeCloseTo(6, 1);
    await expect(shownDrawing(page)).toBeVisible();
  });

  test(`${name}: of two drawings chosen while the video loads, the last one counts`, async ({
    page,
  }) => {
    const release = await holdFile(page);
    await page.goto(`/pages.html?page=${name}&slow=${SESSION[name]}`);
    await addDrawings(page);
    await drawingOf(page, 0).click();
    await settle(page);
    await expect(video(page)).toHaveCount(1);
    await drawingOf(page, 1).click();
    release();
    await expect
      .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState))
      .toBeGreaterThanOrEqual(2);
    await expect.poll(() => timeOf(page)).toBeCloseTo(10, 1);
    await expect(shownDrawing(page)).toBeVisible();
    expect(await video(page).evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  });
}

for (const name of ["watch", "share"] as const) {
  test(`${name}: a note without a drawing chosen before the video is there plays from it`, async ({
    page,
  }) => {
    await page.goto(`/pages.html?page=${name}&slow=${SESSION[name]}`);
    await page.getByRole("button", { name: /0:06/ }).first().click();
    await settle(page);
    await expect.poll(() => timeOf(page)).toBeGreaterThan(6.2);
    expect(await video(page).evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  });
}

/** A note was chosen and the video is on its way: what people press then counts. */
for (const { name, press, time, paused } of [
  { name: "the right arrow goes on from the note", press: ["ArrowRight"], time: 11, paused: false },
  { name: "K keeps it from playing", press: ["k"], time: 6, paused: true },
  { name: "Space does too", press: ["Space"], time: 6, paused: true },
  { name: "Space twice lets it play", press: ["Space", "Space"], time: 6, paused: false },
]) {
  for (const on of ["watch", "share"] as const) {
    test(`${on}: while the video loads, ${name}`, async ({ page }) => {
      const release = await holdFile(page);
      await page.goto(`/pages.html?page=${on}&slow=${SESSION[on]}`);
      await page.getByRole("button", { name: /0:06/ }).first().click();
      await settle(page);
      await expect(video(page)).toHaveCount(1);
      await video(page).locator("xpath=ancestor::*[@tabindex][1]").focus();
      for (const key of press) await page.keyboard.press(key);
      release();
      const state = () =>
        video(page).evaluate((element: HTMLVideoElement) => ({
          ready: element.readyState >= 2 && !element.seeking,
          paused: element.paused,
        }));
      await expect.poll(state).toEqual({ ready: true, paused });
      const at = await timeOf(page);
      expect(at).toBeGreaterThan(time - 0.1);
      expect(at).toBeLessThan(time + 2);
      if (paused) expect(at).toBeCloseTo(time, 1);
    });
  }
}

for (const on of ["video", "watch", "share"] as const) {
  for (const drawn of on === "video" ? [true] : [true, false]) {
    test(`${on}: a ${drawn ? "drawing" : "note"} survives a stream that fails before it starts`, async ({
      page,
    }) => {
      let broken = true;
      await page.route("**/sample.mp4*", (route) => {
        if (broken) return route.fulfill({ status: 403 });
        return route.continue();
      });
      await page.goto(`/pages.html?page=${on}&slow=${SESSION[on]}`);
      await addDrawings(page);
      if (drawn) await drawingOf(page, 0).click();
      else await page.getByRole("button", { name: /0:02/ }).first().click();
      await settle(page);
      // The player reports it, and a new stream is asked for.
      await expect.poll(async () => (await sent(page, SESSION[on])).length).toBe(2);
      broken = false;
      await settle(page);
      await expect
        .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState))
        .toBeGreaterThanOrEqual(2);
      if (drawn) {
        await expect.poll(() => timeOf(page)).toBeCloseTo(6, 1);
        await expect(shownDrawing(page)).toBeVisible();
      } else {
        await expect.poll(() => timeOf(page)).toBeGreaterThan(2.1);
      }
      expect(await video(page).evaluate((element: HTMLVideoElement) => element.paused)).toBe(drawn);
    });
  }
}

for (const chosen of [true, false]) {
  test(`a failed original goes on ${chosen ? "at the note chosen meanwhile" : "where it was"}`, async ({
    page,
  }) => {
    const ORIGINAL = "videoActions:getOriginalPlaybackUrl";
    await page.goto(`/pages.html?page=video&slow=${SESSION.video}`);
    await addDrawings(page);
    // Not encoded yet: only the original plays.
    await page.evaluate((original) => {
      const ready = window.fake.queries["videos:get"];
      window.fake.queries["videos:get"] = (args) => ({
        ...(ready(args) as object),
        status: "processing",
        bucketPlayback: undefined,
      });
      window.fake.actions[original] = () => ({ url: "/sample.mp4?original=1" });
      window.fake.refresh();
    }, ORIGINAL);
    await expect
      .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState))
      .toBeGreaterThanOrEqual(2);
    await seek(page, 8);
    await video(page).evaluate((element: HTMLVideoElement) => element.play());
    await page.evaluate((original) => {
      window.fake.actions[original] = () =>
        new Promise((done) => {
          window.fake.settle = () => done({ url: "/sample.mp4?original=2" });
        });
    }, ORIGINAL);
    await video(page).evaluate((element) => void element.dispatchEvent(new Event("error")));
    await expect(video(page)).toHaveCount(0);
    if (chosen) await drawingOf(page, 0).click();
    await settle(page);

    const paused = () => video(page).evaluate((element: HTMLVideoElement) => element.paused);
    if (chosen) {
      await expect.poll(() => timeOf(page)).toBeCloseTo(6, 1);
      await expect(shownDrawing(page)).toBeVisible();
      expect(await paused()).toBe(true);
    } else {
      await expect.poll(() => timeOf(page)).toBeGreaterThan(8);
      await expect.poll(paused).toBe(false);
    }
  });
}

test("compare: a step forward while playing fast goes forward", async ({ page }) => {
  await open(page, "video");
  await page
    .getByRole("button", { name: /Select video version/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Compare versions" }).click();
  const dialog = page.getByRole("dialog", { name: "Compare versions" });
  const ready = () =>
    dialog
      .locator("video")
      .evaluateAll((all) => all.every((v) => (v as HTMLVideoElement).readyState >= 3));
  await expect.poll(ready).toBe(true);
  await dialog.getByLabel("Speed").selectOption("2");
  await dialog.getByRole("button", { name: "Play both" }).click();
  const leader = dialog.locator("video").first();
  await expect
    .poll(() => leader.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(1);
  // Just before the time on screen is read again, so it is as old as it gets.
  const moved = await leader.evaluate(async (v: HTMLVideoElement) => {
    const label = () => document.querySelector<HTMLInputElement>("[aria-label=Time]")!.value;
    const old = label();
    while (label() === old) await new Promise((next) => setTimeout(next, 1));
    await new Promise((next) => setTimeout(next, 80));
    const before = v.currentTime;
    document.querySelector<HTMLElement>('[aria-label="Forward one frame"]')!.click();
    return v.currentTime - before;
  });
  expect(moved).toBeGreaterThan(0.02);
  expect(moved).toBeLessThan(0.06);
});

test("a drawing that was only looked at is gone after another cut", async ({ page }) => {
  await open(page, "video");
  await page.evaluate(() => {
    const strokes = [{ tool: "box", color: "red", points: [0.2, 0.2, 0.6, 0.6] }];
    window.fake.queries["drawings:get"] = () => ({ strokes });
    const [note] = window.fake.queries["comments:getThreaded"]({}) as Array<object>;
    window.fake.queries["comments:getThreaded"] = () => [
      { ...note, timestampSeconds: 0, drawingId: "drawing" },
    ];
    window.fake.refresh();
  });
  const shown = page.getByRole("img", { name: "Drawing on the picture" });
  await page.getByRole("button", { name: "Show the drawing" }).first().click();
  await expect(shown).toBeVisible();
  await goTo(page, "v2");
  await expect(shown).toHaveCount(0);
  await goTo(page, "v1");
  await expect
    .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState))
    .toBeGreaterThanOrEqual(2);
  await painted(page);
  await expect(shown).toHaveCount(0);
});

test("script: a reply goes along when its thread moves, also while it is sent", async ({
  page,
}) => {
  await open(page, "notes");
  const move = (moved: string) =>
    page.evaluate((to) => {
      window.fake.params = { ...window.fake.params, moved: to };
      window.fake.refresh();
    }, moved);
  const reply = (place: string) => page.getByRole("region", { name: place }).getByRole("textbox");
  await page.getByRole("button", { name: "Reply" }).first().click();
  await reply("Scene").fill("Half a thought");
  await move("yes");
  await expect(reply("Whole script")).toHaveValue("Half a thought");

  await hold(page, "scriptNotes:add");
  await page
    .getByRole("region", { name: "Whole script" })
    .getByRole("button", { name: "Reply" })
    .first()
    .click();
  await move("");
  await expect(reply("Scene")).not.toBeEditable();
  await settle(page, "Wait a minute.");
  await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(reply("Scene")).toHaveValue("Half a thought");
  await page.getByRole("button", { name: "Reply" }).first().click();
  await settle(page);
  await expect(reply("Scene")).toHaveCount(0);
  await page.getByRole("button", { name: "Reply" }).first().click();
  await expect(reply("Scene")).toHaveValue("");
});

test("a reply can't be closed with Escape while it is sent", async ({ page }) => {
  await open(page, "video");
  const note = page.locator("aside .group", { hasText: "Note 1" });
  await note.locator("button[aria-haspopup=menu]").click();
  await page.getByRole("menuitem", { name: "Reply" }).click();
  const reply = page.getByPlaceholder("Write a reply...");
  await reply.fill("Yes");
  await hold(page, SEND);
  await reply.press("Enter");
  await expect(reply).not.toBeEditable();
  await reply.press("Escape");
  await settle(page, "Wait a minute.");
  await expect(reply).toHaveValue("Yes");
  await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
  await reply.press("Escape");
  await expect(reply).toHaveCount(0);
});

const PERSONAL = {
  email: "leo@example.test",
  name: "Leo",
  message: null,
  versionNumber: 1,
  isNewest: true,
  noteCount: 0,
  decision: null,
};

test("share: a personal link never offers to sign in", async ({ page }) => {
  const signIn = page.getByRole("link", { name: /Sign in/ });
  await open(page, "share");
  // Not known yet whose link it is.
  await page.evaluate(() => {
    window.fake.guest = true;
    window.fake.refresh();
  });
  await expect(page.getByLabel("Your name")).toBeVisible();
  await expect(signIn).toHaveCount(0);
  await page.evaluate((personal) => {
    window.fake.queries["videoReviews:forGrant"] = () => personal;
    window.fake.refresh();
  }, PERSONAL);
  await expect(page.getByText(PERSONAL.email)).toBeVisible();
  await expect(signIn).toHaveCount(0);
});

test("share: an answer being written survives a new grant, and is sent with it", async ({
  page,
}) => {
  const DECIDE = "videoReviews:decide";
  await open(page, "share");
  await page.evaluate((personal) => {
    window.fake.guest = true;
    window.fake.queries["videoReviews:forGrant"] = () => personal;
    window.fake.refresh();
  }, PERSONAL);
  await page.getByRole("button", { name: "Request changes" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Shorter, please");

  // The first grant ends. Until there is another, nobody knows whose link it is.
  await page.evaluate(() => {
    const { queries, actions } = window.fake;
    const shared = queries["videos:getByShareGrant"];
    const personal = queries["videoReviews:forGrant"];
    const working = (args: Record<string, unknown>) => args.grantToken === "grant-2";
    queries["videos:getByShareGrant"] = (args) => (working(args) ? shared(args) : null);
    queries["videoReviews:forGrant"] = (args) => (working(args) ? personal(args) : null);
    const issue = actions["shareLinks:issueAccessGrant"];
    actions["shareLinks:issueAccessGrant"] = (args) =>
      new Promise((done) => {
        window.fake.settle = () => done(issue(args));
      });
    window.fake.refresh();
  });
  await expect.poll(async () => (await sent(page, "shareLinks:issueAccessGrant")).length).toBe(2);
  await expect(dialog.getByRole("textbox")).toHaveValue("Shorter, please");
  await expect(page.locator('a[href*="/sign-in"]')).toHaveCount(0);
  await settle(page);
  await expect(dialog.getByRole("textbox")).toHaveValue("Shorter, please");

  await hold(page, DECIDE);
  await dialog.getByRole("button", { name: "Request changes" }).click();
  await expect(dialog.getByRole("textbox")).not.toBeEditable();
  await settle(page, "Wait a minute.");
  await expect(dialog.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(dialog.getByRole("textbox")).toBeEditable();
  await dialog.getByRole("button", { name: "Request changes" }).click();
  await settle(page);
  await expect(dialog).toHaveCount(0);
  const answer = { grantToken: "grant-2", outcome: "changes_requested", note: "Shorter, please" };
  expect(await sent(page, DECIDE)).toEqual([answer, answer]);
});

test("who is asked for approval can't change while it is sent", async ({ page }) => {
  await open(page, "video");
  await page.evaluate(() => {
    window.fake.queries["videoReviews:list"] = () => ({
      reviews: [],
      previous: [],
      canSend: true,
      status: null,
    });
    window.fake.hold("videoReviews:send");
    window.fake.refresh();
  });
  await page.getByRole("button", { name: "Ask for approval" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email of person 1").fill("leo@example.test");
  await dialog.getByRole("button", { name: "Add another person" }).click();
  await dialog.getByLabel("Email of person 2").fill("zoe@example.test");
  await dialog.getByRole("button", { name: "Send for review" }).click();
  for (const box of await dialog.getByRole("textbox").all()) await expect(box).not.toBeEditable();
  await expect(dialog.getByRole("button", { name: "Add another person" })).toBeDisabled();
  const leaveOut = dialog.getByRole("button", { name: /^Leave out/ });
  await expect(leaveOut).toHaveCount(2);
  for (const button of await leaveOut.all()) await expect(button).toBeDisabled();
  await settle(page, "Wait a minute.");
  await expect(dialog.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(dialog.getByLabel("Email of person 1")).toBeEditable();

  await dialog.getByRole("button", { name: "Send for review" }).click();
  await settle(page);
  await expect(dialog).toHaveCount(0);
  const [first, second] = await sent(page, "videoReviews:send");
  expect(first).toMatchObject({
    reviewers: [{ email: "leo@example.test" }, { email: "zoe@example.test" }],
  });
  expect(second).toEqual(first);
});

test("share: an ordinary link offers to sign in", async ({ page }) => {
  await open(page, "share");
  await page.evaluate(() => {
    window.fake.guest = true;
    window.fake.queries["videoReviews:forGrant"] = () => null;
    window.fake.refresh();
  });
  await expect(page.getByRole("link", { name: /Sign in/ })).toBeVisible();
});

test("script: a reply being written stays when its thread folds away", async ({ page }) => {
  await open(page, "notes");
  await page.getByRole("button", { name: "Show 1 resolved" }).click();
  const thread = (text: string) => page.getByRole("listitem").filter({ hasText: text });
  await thread("Note b").getByRole("button", { name: "Reply" }).click();
  await thread("Note b").getByRole("textbox").fill("Half a thought");
  await page.getByRole("button", { name: "Hide 1 resolved" }).click();
  await expect(thread("Note b").getByRole("textbox")).toHaveValue("Half a thought");

  // The same when someone else resolves it meanwhile.
  await thread("Note a").getByRole("button", { name: "Reply" }).click();
  await thread("Note a").getByRole("textbox").fill("Another one");
  await page.evaluate(() => {
    window.fake.params = { ...window.fake.params, resolvedNotes: "ab" };
    window.fake.refresh();
  });
  await expect(thread("Note a").getByRole("textbox")).toHaveValue("Another one");
  await thread("Note a").getByRole("button", { name: "Cancel" }).click();
  await expect(thread("Note a")).toHaveCount(0);
});

test("script: a note can't be cancelled or drawn on while it is sent", async ({ page }) => {
  await open(page, "notes");
  await page.getByRole("button", { name: "Add a note" }).click();
  await page.getByRole("button", { name: "Draw on the picture" }).click();
  await draw(page);
  const drawn = await lines(page);
  expect(drawn).toBeGreaterThan(0);
  const text = page.getByRole("textbox");
  await text.fill("Can she wear red?");
  await hold(page, "scriptNotes:add");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await draw(page);
  expect(await lines(page)).toBe(drawn);

  await settle(page, "Wait a minute.");
  await expect(page.getByRole("alert")).toHaveText("Wait a minute.");
  await expect(text).toHaveValue("Can she wear red?");
  expect(await lines(page)).toBe(drawn);
  await page.getByRole("button", { name: "Add note" }).click();
  await settle(page);
  await expect(text).toHaveCount(0);
});

test("compare closes when one of its versions is deleted", async ({ page }) => {
  await open(page, "video");
  await page
    .getByRole("button", { name: /Select video version/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Compare versions" }).click();
  const dialog = page.getByRole("dialog", { name: "Compare versions" });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    const all = window.fake.queries["videos:listVersions"];
    window.allVersions = all;
    window.fake.queries["videos:listVersions"] = (args) =>
      (all(args) as Array<{ _id: string }>).filter(({ _id }) => _id === "v1");
    window.fake.refresh();
  });
  await expect(dialog).toHaveCount(0);
  // Closed, not only hidden: the page's own player has the keys again.
  await page.evaluate(() => {
    window.fake.queries["videos:listVersions"] = window.allVersions!;
    window.fake.refresh();
  });
  await expect(page.getByRole("button", { name: /Select video version/ }).first()).toBeVisible();
  await painted(page);
  await expect(dialog).toHaveCount(0);
  await page.locator("body").press("Space");
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});

test("script: an older version still says what was answered", async ({ page }) => {
  await open(page, "review");
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  await page.getByLabel("Version").selectOption("1");
  await expect(page.getByText("You approved version 1.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("button", { name: "Read version 2" }).click();
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(page.getByText("You approved version 1.")).toHaveCount(0);
});

test("script: what changed behind the send dialog can't be sent from it", async ({ page }) => {
  const SEND_SCRIPT = "scriptSending:send";
  await open(page, "script");
  await page.getByRole("button", { name: "Send version 2" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email of person 1").fill("leo@example.test");
  // Someone else changes the draft, and the server refuses what was on screen.
  await page.evaluate((name) => {
    const script = window.fake.queries["scripts:get"];
    window.fake.queries["scripts:get"] = (args) => ({
      ...(script(args) as object),
      draftRevision: 4,
      editedSinceSent: true,
      scenes: [{ id: "scene", picture: "Night.", sound: "Piano." }],
    });
    window.fake.fail(name, "The script changed while this was open.");
    window.fake.refresh();
  }, SEND_SCRIPT);
  for (const times of [1, 2]) {
    await dialog.getByRole("button", { name: "Send for review" }).click();
    await expect.poll(async () => (await sent(page, SEND_SCRIPT)).length).toBe(times);
    await expect(dialog.getByRole("alert")).toHaveText("The script changed while this was open.");
  }
  for (const call of await sent(page, SEND_SCRIPT)) {
    expect(call).toMatchObject({ draftRevision: 3, expectedLatestVersion: 1 });
  }

  // Opened again with the new text on screen, it can be.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Night.")).toBeVisible();
  await page.getByRole("button", { name: "Send version 2" }).click();
  await dialog.getByLabel("Email of person 1").fill("leo@example.test");
  await dialog.getByRole("button", { name: "Send for review" }).click();
  await expect.poll(async () => (await sent(page, SEND_SCRIPT)).length).toBe(3);
  expect((await sent(page, SEND_SCRIPT))[2]).toMatchObject({ draftRevision: 4 });
});

test("script: on paper, only the text that was sent carries its version number", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.print = () => {
      window.printed = document.querySelector(".print-sheet")!.textContent!;
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await open(page, "script");
  const print = async () => {
    await page.evaluate(() => (window.printed = undefined));
    await page.getByRole("button", { name: "Print or download" }).click();
    await page.getByRole("menuitem", { name: /Print or save/ }).click();
    await expect.poll(() => page.evaluate(() => window.printed)).toBeTruthy();
    return (await page.evaluate(() => window.printed))!;
  };
  expect(await print()).toContain("Version 1.");

  await hold(page, "scripts:save");
  await page.getByLabel("We see").fill("Night.");
  const edited = await print();
  expect(edited).toContain("Night.");
  expect(edited).toContain("Draft.");
  expect(edited).not.toContain("Version 1.");
});

test("video: J while the video loads plays backward from the chosen note", async ({ page }) => {
  const release = await holdFile(page);
  await page.goto(`/pages.html?page=video&slow=${SESSION.video}`);
  await page.locator("aside").getByRole("button", { name: /0:10/ }).first().click();
  await settle(page);
  await expect(video(page)).toHaveCount(1);
  await page.keyboard.press("j");
  release();
  await expect.poll(() => timeOf(page)).toBeGreaterThan(8);
  await expect.poll(() => timeOf(page)).toBeLessThan(9.5);
});

for (const on of ["watch", "share"] as const) {
  test(`${on}: a note still plays when the stream fails on the way to its frame`, async ({
    page,
  }) => {
    await page.goto(`/pages.html?page=${on}&slow=${SESSION[on]}`);
    // Once the length is known, and before there is anything to play.
    await page.evaluate(() => {
      const fail = (event: Event) => {
        window.removeEventListener("loadedmetadata", fail, true);
        queueMicrotask(() => event.target!.dispatchEvent(new Event("error")));
      };
      window.addEventListener("loadedmetadata", fail, true);
    });
    await page.getByRole("button", { name: /0:06/ }).first().click();
    await settle(page);
    await expect.poll(async () => (await sent(page, SESSION[on])).length).toBe(2);
    await settle(page);
    await expect
      .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.paused))
      .toBe(false);
    await expect.poll(() => timeOf(page)).toBeGreaterThan(6.1);
    expect(await timeOf(page)).toBeLessThan(9);
  });
}

test("a drawing belongs to the frame on screen, not to the last reported time", async ({
  page,
}) => {
  await open(page, "video");
  await seek(page, 8);
  await video(page).evaluate((element: HTMLVideoElement) => element.play());
  await expect.poll(() => timeOf(page)).toBeGreaterThan(8.5);
  // Time is reported a few times a second; start as far from the last one as it gets.
  await video(page).evaluate(async (element: HTMLVideoElement) => {
    await new Promise((next) => element.addEventListener("timeupdate", next, { once: true }));
    await new Promise((next) => setTimeout(next, 150));
    const buttons = [...document.querySelectorAll("button")];
    buttons.find((button) => button.textContent!.includes("Draw on the picture"))!.click();
  });
  await draw(page);
  await sidebar(page).fill("This frame");
  const shown = await timeOf(page);
  await sidebar(page).press("Enter");
  await expect(sidebar(page)).toHaveValue("");
  const [call] = await sent(page, SEND);
  expect(Math.abs((call.timestampSeconds as number) - shown)).toBeLessThan(0.02);
});

test("compare: both versions end on their last frame", async ({ page }) => {
  await open(page, "video");
  await page
    .getByRole("button", { name: /Select video version/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Compare versions" }).click();
  const videos = page.getByRole("dialog", { name: "Compare versions" }).locator("video");
  const all = <T>(read: (element: HTMLVideoElement) => T) =>
    videos.evaluateAll((list, source) => {
      const run = new Function(`return (${source})`)() as (element: Element) => unknown;
      return list.map(run);
    }, String(read)) as Promise<T[]>;
  await expect.poll(() => all((v) => v.readyState >= 3)).toEqual([true, true]);
  await page.getByLabel("Time", { exact: true }).fill("18.5");
  await expect.poll(() => all((v) => v.readyState >= 3 && !v.seeking)).toEqual([true, true]);
  await page.getByRole("button", { name: "Play both" }).click();
  // The second one falls behind a little, as two streams do, just before the end.
  await videos.nth(0).evaluate(async (leader: HTMLVideoElement) => {
    const follower = document.querySelectorAll<HTMLVideoElement>("[role=dialog] video")[1];
    while (leader.currentTime < leader.duration - 0.15) {
      await new Promise((next) => requestAnimationFrame(next));
    }
    follower.pause();
  });
  await expect(page.getByRole("button", { name: "Play both" })).toBeVisible();
  await expect.poll(() => all((v) => v.duration - v.currentTime < 0.02)).toEqual([true, true]);
});

test("watch: letting go of the timeline while the stream is replaced ends the drag", async ({
  page,
}) => {
  await open(page, "watch");
  await video(page).evaluate((element: HTMLVideoElement) => element.play());
  const track = page.locator("div.cursor-pointer.rounded-full.h-3");
  const box = (await track.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 3 });

  const release = await holdFile(page);
  await video(page).evaluate((element) => void element.dispatchEvent(new Event("error")));
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBe(0);
  await page.mouse.move(box.x + box.width * 0.6, y);
  await page.mouse.up();
  release();
  // It goes on from where it was let go, and the time on screen moves again.
  await expect.poll(() => timeOf(page)).toBeGreaterThan(10.2);
  expect(await timeOf(page)).toBeLessThan(14);
  await expect(page.locator("aside form").getByText(/Comment at 0?0:1[1-5]/)).toBeVisible();
});
