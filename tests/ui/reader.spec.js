import { expect, test } from "@playwright/test";
import { open } from "./helpers.js";

test("the screen is kept awake only while a song is open", async ({ page }) => {
  await page.addInitScript(() => {
    window.wakeCalls = [];
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: {
      request: async kind => {
        window.wakeCalls.push(`request:${kind}`);
        return { release: async () => { window.wakeCalls.push("release"); } };
      },
    } });
  });
  const calls = () => page.evaluate(() => window.wakeCalls);
  await open(page);
  expect(await calls()).toEqual([]);

  await page.locator("#library-list .song-load").first().click();
  await expect.poll(calls).toEqual(["request:screen"]);
  await page.getByRole("button", { name: "Back to library" }).click();
  await expect.poll(calls).toEqual(["request:screen", "release"]);
});

test("a setlist plays without full screen and the arrow keys change songs", async ({ page }) => {
  await page.addInitScript(() => { Element.prototype.requestFullscreen = undefined; });
  await open(page, "#/set/s");
  await page.getByRole("button", { name: "Play setlist" }).click();
  await expect(page).toHaveURL(/#\/set\/s\/1$/);
  await expect(page.locator("#song-display")).toContainText("first song words");
  await expect(page.locator("#message")).toBeEmpty();

  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#\/set\/s\/2$/);
  await expect(page.locator("#setlist-position")).toHaveText("2 / 2 · Last song");
  await expect(page.locator("#song-display")).toContainText("second song words");
});

test("an update waits until the song is closed before it reloads the page", async ({ page }) => {
  // A reload discards the page, so a failed evaluation also means "not the same load".
  const update = () => page.evaluate(() => {
    window.sameLoad = true;
    navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
  }).catch(() => {});
  const sameLoad = () => page.evaluate(() => window.sameLoad === true).catch(() => false);
  await open(page, "#/song/a");
  await page.waitForFunction(() => navigator.serviceWorker.controller);

  await update();
  await page.waitForTimeout(300);
  expect(await sameLoad()).toBe(true);
  await expect(page.locator("#song-display")).toContainText("first song words");

  await page.getByRole("button", { name: "Back to library" }).click();
  await expect.poll(sameLoad).toBe(false);
  await expect(page).toHaveURL(/#\/$/);

  // In the library nothing is interrupted, so the update applies at once.
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await update();
  await expect.poll(sameLoad).toBe(false);
});
