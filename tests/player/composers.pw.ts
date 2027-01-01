// Notes and drawings on their way while people go on: nothing written may be lost,
// or end up somewhere else.
import { expect, test, type Page } from "@playwright/test";
import type { Fake } from "./stubs/fake";

declare const window: Window & { fake: Fake; allVersions?: Fake["queries"][string] };

const SEND = "comments:create";
const PHONE = { width: 390, height: 844 };
const video = (page: Page) => page.locator("video").first();
const sidebar = (page: Page) => page.locator("aside textarea").last();
const layer = (page: Page) => page.getByRole("application", { name: "Draw on the picture" });
const lines = (page: Page) => layer(page).locator("path").count();

async function open(page: Page, query: string) {
  await page.goto(`/pages.html?page=${query}`);
  if (query === "notes") return;
  await expect
    .poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState))
    .toBeGreaterThanOrEqual(2);
}
const hold = (page: Page, name: string) => page.evaluate((n) => window.fake.hold(n), name);
const settle = (page: Page, error?: string) => page.evaluate((e) => window.fake.settle(e), error);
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
  await page.waitForTimeout(200);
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
  await page
    .getByRole("button", { name: /^Jump to comment/ })
    .first()
    .evaluate((marker: HTMLElement) => marker.click());
  await page.locator("aside").getByRole("button", { name: /0:06/ }).first().click();
  expect(asked).toBe(0);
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
  const sent = await page.evaluate(
    (name) => window.fake.calls.filter((call) => call.name === name).map(({ args }) => args),
    SEND,
  );
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ text: "Swap this shot", drawing: [{}] });
});

test("share: a personal link never offers to sign in", async ({ page }) => {
  const signIn = page.getByRole("link", { name: /Sign in/ });
  const answer = (value: unknown) =>
    page.evaluate((v) => {
      window.fake.guest = true;
      window.fake.queries["videoReviews:forGrant"] = () => v;
      window.fake.refresh();
    }, value);
  await open(page, "share");
  await answer(undefined);
  await expect(page.getByLabel("Your name")).toBeVisible();
  await expect(signIn).toHaveCount(0);

  await answer({ email: "leo@example.test", versionNumber: 1, isNewest: true, noteCount: 0 });
  await expect(page.getByText("leo@example.test")).toBeVisible();
  await expect(signIn).toHaveCount(0);
  // Its grant ended, and a new one is on its way.
  await answer(null);
  await page.waitForTimeout(100);
  await expect(signIn).toHaveCount(0);
  await expect(page.getByText("leo@example.test")).toBeVisible();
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
  await text.press("Escape");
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
  await page.waitForTimeout(100);
  await expect(dialog).toHaveCount(0);
  await page.locator("body").press("Space");
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});
