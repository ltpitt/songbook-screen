import { expect, test } from "@playwright/test";
import { library, open, storedTitles } from "./helpers.js";

test.describe("on a device set to dark", () => {
  test.use({ colorScheme: "dark" });

  test("the app follows the device and Settings can override it", async ({ page }) => {
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    await open(page, "#/settings");
    expect(await theme()).toBe("dark");
    const dark = await background();

    await page.getByText("Light", { exact: true }).click();
    expect(await theme()).toBeUndefined();
    expect(await background()).not.toBe(dark);

    // The choice is kept, and is in place before the app script runs.
    await page.reload();
    expect(await theme()).toBeUndefined();
    await expect(page.getByLabel("Light")).toBeChecked();

    await page.getByText("Device", { exact: true }).click();
    expect(await theme()).toBe("dark");
    expect(await background()).toBe(dark);
  });
});

test("a device set to light stays light until Dark is chosen", async ({ page }) => {
  await open(page, "#/settings");
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBeUndefined();
  await page.getByText("Dark", { exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
});

test("the browser's storage limit is measured once and the share in use is shown", async ({ page }) => {
  await open(page, "#/settings");
  const entry = key => page.evaluate(name => localStorage.getItem(name), key);
  await expect(page.locator("#storage-status")).toBeHidden();
  await expect.poll(async () => Number(await entry("songbook-screen/capacity")), { timeout: 15_000 }).toBeGreaterThan(1_000_000);

  await expect(page.locator("#storage-status")).toHaveText("Your library fills less than 1% of the space this browser allows.");
  // Measuring leaves nothing behind and the library is intact.
  expect(await entry("songbook-screen/probe")).toBeNull();
  expect(await storedTitles(page)).toEqual(["Alpha Song", "Beta Song"]);
});

test("a nearly full library is flagged on the settings button and explained in Settings", async ({ page }) => {
  const data = library({ backedUp: Date.now() });
  const capacity = Math.round(JSON.stringify(data).length / 0.9);
  await open(page, "", data, { "songbook-screen/capacity": String(capacity) });
  await expect(page.locator("#backup-dot")).toBeVisible();

  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(page.locator("#storage-status")).toHaveText(/^Your library fills (8|9)\d% of the space this browser allows\. Once it is full, changes can no longer be saved\./);
});
