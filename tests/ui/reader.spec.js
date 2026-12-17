import { expect, test } from "@playwright/test";
import { offlineReady, open, stored } from "./helpers.js";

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
  // The app listens for updates from the moment it reports being ready.
  const started = () => offlineReady(page);
  await open(page, "#/song/a");
  await started();

  await update();
  await page.waitForTimeout(300);
  expect(await sameLoad()).toBe(true);
  await expect(page.locator("#song-display")).toContainText("first song words");

  await page.getByRole("button", { name: "Back to library" }).click();
  await expect.poll(sameLoad).toBe(false);
  await expect(page).toHaveURL(/#\/$/);

  // In the library nothing is interrupted, so the update applies at once.
  await started();
  await update();
  await expect.poll(sameLoad).toBe(false);
});

test("transposing shifts the chords on screen, is remembered and leaves the saved text alone", async ({ page }) => {
  await open(page, "#/song/a");
  await expect(page.locator("#song-display")).toContainText("C  G");
  const up = page.getByRole("button", { name: "Transpose up a semitone" });
  await up.click();
  await up.click();
  await expect(page.locator("#song-display")).toContainText("D  A\nfirst song words");
  await expect(page.locator("#transpose-value")).toHaveText("+2");

  await page.reload();
  await expect(page.locator("#song-display")).toContainText("D  A\nfirst song words");
  const song = (await stored(page)).songs.find(entry => entry.id === "a");
  expect(song).toMatchObject({ content: "C  G\nfirst song words", transpose: 2 });

  // Four semitones down from +2 is two below the original, which a capo on fret 2 undoes.
  const down = page.getByRole("button", { name: "Transpose down a semitone" });
  for (let i = 0; i < 4; i++) await down.click();
  await expect(page.locator("#song-display")).toContainText("Bb F\nfirst song words");
  await expect(page.locator("#transpose-label")).toHaveText("Transpose (capo 2 for the original key)");

  // Another song starts in its own key.
  await page.goto("./#/song/b");
  await expect(page.locator("#song-display")).toContainText("Am  F");
  await expect(page.locator("#transpose-value")).toHaveText("0");
});

test("a downloaded update is told to take over only once the song is closed", async ({ page }) => {
  await page.addInitScript(() => {
    window.sent = [];
    const waiting = { state: "installed", addEventListener() {}, postMessage: message => window.sent.push(message) };
    const registration = { installing: null, waiting, active: {}, addEventListener() {} };
    navigator.serviceWorker.register = async () => registration;
    Object.defineProperty(navigator.serviceWorker, "ready", { value: Promise.resolve(registration) });
  });
  const sent = () => page.evaluate(() => window.sent);
  await open(page, "#/song/a");
  await offlineReady(page);
  expect(await sent()).toEqual([]);

  await page.getByRole("button", { name: "Back to library" }).click();
  await expect.poll(sent).toEqual(["activate"]);
});

test("an app left open looks for a new version when it changes screen or is shown again", async ({ page }) => {
  await page.addInitScript(() => {
    window.looked = 0;
    window.later = 0;
    const now = Date.now;
    Date.now = () => now() + window.later;
    const registration = { installing: null, waiting: null, active: {}, addEventListener() {}, update: async () => { window.looked++; } };
    navigator.serviceWorker.register = async () => registration;
    Object.defineProperty(navigator.serviceWorker, "ready", { value: Promise.resolve(registration) });
  });
  const looked = () => page.evaluate(() => window.looked);
  const minutesPass = minutes => page.evaluate(ms => { window.later += ms; }, minutes * 60_000);
  await open(page, "#/song/a");
  await offlineReady(page);
  // The browser looked when the page loaded, so the app does not look again straight away.
  await page.getByRole("button", { name: "Back to library" }).click();
  expect(await looked()).toBe(0);

  await minutesPass(5);
  await page.locator("#library-list .song-load").first().click();
  await expect.poll(looked).toBe(1);
  await page.getByRole("button", { name: "Back to library" }).click();
  expect(await looked()).toBe(1);

  await minutesPass(5);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(looked).toBe(2);
});
