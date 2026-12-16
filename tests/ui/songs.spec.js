import { expect, test } from "@playwright/test";
import { open, row, stored, storedTitles } from "./helpers.js";

test("a new song is saved, opens in the reader and survives a reload", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Add song" }).click();
  await page.getByLabel("Song title").fill("Gamma Song");
  await page.getByLabel("Song text").fill("D  A\nthird song words");
  await page.getByRole("button", { name: "Save to library" }).click();
  await expect(page).toHaveURL(/#\/song\//);
  await expect(page.locator("#song-display")).toContainText("third song words");

  await page.reload();
  await expect(page.locator("#song-display")).toContainText("third song words");
  await page.getByRole("link", { name: "Back to your library" }).click();
  await expect(row(page, "Gamma Song")).toBeVisible();
});

test("editing a song saves the change and returns to it", async ({ page }) => {
  await open(page, "#/song/a");
  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByLabel("Song text").fill("C  G\nrewritten words");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/#\/song\/a$/);
  await expect(page.locator("#song-display")).toContainText("rewritten words");
  expect((await stored(page)).songs.find(song => song.id === "a").content).toBe("C  G\nrewritten words");
});

test("deleting the song that was last opened leaves no draft behind", async ({ page }) => {
  const dialogs = await open(page, "#/song/a");
  await page.getByRole("button", { name: "Back to library" }).click();
  await row(page, "Alpha Song").getByRole("button", { name: /^Delete/ }).click();
  await expect(row(page, "Alpha Song")).toHaveCount(0);
  expect(dialogs).toHaveLength(1);

  await row(page, "Beta Song").locator(".song-load").click();
  await expect(page.locator("#song-display")).toContainText("second song words");
  expect(dialogs).toHaveLength(1);

  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Add song" }).click();
  await expect(page.getByLabel("Song title")).toHaveValue("");
  await expect(page.getByLabel("Song text")).toHaveValue("");
  expect(await storedTitles(page)).toEqual(["Beta Song"]);
});

test("a damaged address falls back to the library and the app still starts", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await open(page, "#/song/%E0%A4%A");
  await expect(page).toHaveURL(/#\/$/);
  await expect(row(page, "Alpha Song")).toBeVisible();
  await expect(page.locator("#offline-status")).toHaveText("Ready for offline use.");
  expect(errors).toEqual([]);
});
