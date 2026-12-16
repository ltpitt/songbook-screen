import { expect, test } from "@playwright/test";
import { open } from "./helpers.js";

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
