import { expect, test } from "@playwright/test";
import { library, open } from "./helpers.js";

// Songs too long to fit on screen, so they scroll.
const long = (id, title) => ({ id, title, content: Array.from({ length: 120 }, (_, i) => `line ${i + 1} of ${title}: ${"la ".repeat(18)}`).join("\n") });
const gig = () => library({ songs: [long("a", "First"), long("b", "Second")], setlists: [{ id: "s", name: "Gig", songIds: ["a", "b"] }] });
const top = page => page.locator("#reading-view").evaluate(view => view.scrollTop);
const toEnd = page => page.locator("#reading-view").evaluate(view => { view.scrollTop = view.scrollHeight; });

test("page buttons are off until Settings turns them on, then turn a screen at a time and go on through the setlist", async ({ page }) => {
  await open(page, "#/set/s/1", gig());
  await expect(page.locator("#song-display")).toContainText("line 1 of First");
  await expect(page.locator("#page-forward")).toBeHidden();

  await page.goto("./#/settings");
  await page.getByLabel("Page buttons").check();
  await page.goto("./#/set/s/1");
  const back = page.locator("#page-back"), forward = page.locator("#page-forward");
  await expect(forward).toBeVisible();
  await expect(back).toBeDisabled();

  // One screen less two lines, so the last lines read stay in view.
  const step = await page.locator("#reading-view").evaluate(view =>
    view.clientHeight - 2 * parseFloat(getComputedStyle(view.querySelector("pre")).lineHeight));
  await forward.click();
  await expect.poll(() => top(page)).toBeGreaterThan(step - 2);
  expect(await top(page)).toBeLessThan(step + 2);
  await back.click();
  await expect.poll(() => top(page)).toBe(0);

  // At the end of a song forward goes to the next one, and back from its start returns.
  await toEnd(page);
  await expect(forward).toHaveAttribute("aria-label", "Next song");
  await forward.click();
  await expect(page).toHaveURL(/#\/set\/s\/2$/);
  await expect(page.locator("#song-display")).toContainText("line 1 of Second");
  await expect(back).toHaveAttribute("aria-label", "Previous song");
  await back.click();
  await expect(page).toHaveURL(/#\/set\/s\/1$/);

  // The last song of the setlist ends there.
  await page.goto("./#/set/s/2");
  await toEnd(page);
  await expect(forward).toBeDisabled();
});

test("Page Down and Page Up page within the song before changing it; ← → change songs at once", async ({ page }) => {
  await open(page, "#/set/s/1", gig());
  await expect(page.locator("#song-display")).toContainText("line 1 of First");
  await page.keyboard.press("PageDown");
  await expect.poll(() => top(page)).toBeGreaterThan(100);
  await expect(page).toHaveURL(/#\/set\/s\/1$/);

  await toEnd(page);
  await page.keyboard.press("PageDown");
  await expect(page).toHaveURL(/#\/set\/s\/2$/);
  await expect(page.locator("#song-display")).toContainText("line 1 of Second");
  await page.keyboard.press("PageUp");
  await expect(page).toHaveURL(/#\/set\/s\/1$/);
  await expect(page.locator("#song-display")).toContainText("line 1 of First");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#\/set\/s\/2$/);

  // Outside a setlist Page Down still pages.
  await page.goto("./#/song/a");
  await expect(page.locator("#song-display")).toContainText("line 1 of First");
  await page.keyboard.press("PageDown");
  await expect.poll(() => top(page)).toBeGreaterThan(100);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  // A mouse brings the controls back as it moves, before any click; a finger does not.
  test("while the controls have faded, a tap on a page button only brings them back", async ({ page }) => {
    await open(page, "#/song/a", gig(), { "songbook-screen/page-buttons": "1" });
    const forward = page.locator("#page-forward");
    await expect(forward).toBeEnabled();
    await page.evaluate(() => document.body.classList.add("controls-idle"));
    await forward.tap();
    await expect(page.locator("body")).not.toHaveClass(/controls-idle/);
    await page.waitForTimeout(500);
    expect(await top(page)).toBe(0);
    await forward.tap();
    await expect.poll(() => top(page)).toBeGreaterThan(100);
  });
});

test("page buttons sit on the left for a left-handed player", async ({ page }) => {
  const settings = { "songbook-screen/page-buttons": "1" };
  await open(page, "#/song/a", gig(), settings);
  const middle = async locator => { const box = await locator.boundingBox(); return box.x + box.width / 2; };
  const frame = await middle(page.locator(".reading-frame"));
  expect(await middle(page.locator("#page-forward"))).toBeGreaterThan(frame);

  await open(page, "#/song/a", gig(), { ...settings, "songbook-screen/left-handed": "1" });
  expect(await middle(page.locator("#page-forward"))).toBeLessThan(frame);
});
