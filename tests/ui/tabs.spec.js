import { expect, test } from "@playwright/test";
import { open, row, stored, storedTitles, STORAGE_KEY } from "./helpers.js";

async function addSong(page, title, text) {
  await page.getByRole("button", { name: "Add song" }).click();
  await page.getByLabel("Song title").fill(title);
  await page.getByLabel("Song text").fill(text);
  await page.getByRole("button", { name: "Save to library" }).click();
  await expect(page).toHaveURL(/#\/song\//);
}

test("a song saved in one tab is kept when another tab saves", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("./");
  await expect(row(other, "Alpha Song")).toBeVisible();

  await addSong(page, "Gamma Song", "D  A\nthird song words");
  await expect(row(other, "Gamma Song")).toBeVisible();

  // Opening a song saves from the other tab's copy of the library.
  await row(other, "Beta Song").locator(".song-load").click();
  await expect(other).toHaveURL(/#\/song\/b$/);
  expect(await storedTitles(other)).toEqual(["Gamma Song", "Alpha Song", "Beta Song"]);
});

test("unsaved edits in one tab survive saves in another, and both end up stored", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("./#/song/a");
  await other.getByRole("button", { name: "Edit song" }).click();
  await other.getByLabel("Song text").fill("C  G\nmy unsaved edit");

  await addSong(page, "Gamma Song", "D  A\nthird song words");
  // The other tab has heard about the new song, and still holds its own edit.
  await expect(other.locator("#library-count")).toHaveText("3");
  await expect(other.getByLabel("Song text")).toHaveValue("C  G\nmy unsaved edit");

  await other.getByRole("button", { name: "Save changes" }).click();
  await expect(other).toHaveURL(/#\/song\/a$/);
  const saved = await stored(other);
  expect(saved.songs.map(song => song.title)).toEqual(["Gamma Song", "Alpha Song", "Beta Song"]);
  expect(saved.songs.find(song => song.id === "a").content).toBe("C  G\nmy unsaved edit");
});

test("a song deleted in another tab closes here without a prompt", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  const dialogs = [];
  other.on("dialog", dialog => { dialogs.push(dialog.message()); dialog.accept(); });
  await other.goto("./#/song/a");
  await expect(other.locator("#song-display")).toContainText("first song words");

  await row(page, "Alpha Song").getByRole("button", { name: /^Delete/ }).click();
  await expect(other).toHaveURL(/#\/$/);
  await row(other, "Beta Song").locator(".song-load").click();
  await expect(other.locator("#song-display")).toContainText("second song words");
  expect(dialogs).toEqual([]);
});

test("two tabs measuring the storage limit at once agree on a sensible value", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("./");
  const capacity = tab => tab.evaluate(() => Number(localStorage.getItem("songbook-screen/capacity")));
  await expect.poll(() => capacity(page), { timeout: 15_000 }).toBeGreaterThan(1_000_000);
  await other.getByRole("button", { name: "Open settings" }).click();
  await expect(other.locator("#storage-status")).toHaveText("Your library fills less than 1% of the space this browser allows.");
});

async function typeDraft(page, title, text) {
  await page.getByRole("button", { name: "Add song" }).click();
  await page.getByLabel("Song title").fill(title);
  await page.getByLabel("Song text").fill(text);
}

test("two tabs each keep their own unsaved draft through a reload", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("./");
  await typeDraft(page, "First draft", "written in the first tab");
  await typeDraft(other, "Second draft", "written in the second tab");

  await page.reload();
  await expect(page.getByLabel("Song title")).toHaveValue("First draft");
  await expect(page.getByLabel("Song text")).toHaveValue("written in the first tab");
  await other.reload();
  await expect(other.getByLabel("Song title")).toHaveValue("Second draft");
});

test("a tab with nothing unsaved leaves another tab's draft for the next start", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("./");
  await typeDraft(page, "Only draft", "not saved yet");

  // Opening a song saves from the other tab, which has no unsaved text of its own.
  await row(other, "Beta Song").locator(".song-load").click();
  await expect(other.locator("#song-display")).toContainText("second song words");
  expect((await stored(other)).draft).toMatchObject({ title: "Only draft", content: "not saved yet" });

  // A tab opened later, like the app after a restart, finds the draft waiting.
  const later = await context.newPage();
  await later.goto("./#/add");
  await expect(later.getByLabel("Song title")).toHaveValue("Only draft");
});

test("a tab that missed the news of a save catches up when it is focused", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("./");
  await expect(row(other, "Alpha Song")).toBeVisible();

  // Save a song behind the other tab's back: no storage event reaches the tab that writes.
  await other.evaluate(key => {
    const saved = JSON.parse(localStorage.getItem(key));
    saved.songs.unshift({ id: "g", title: "Gamma Song", content: "D  A" });
    localStorage.setItem(key, JSON.stringify(saved));
  }, STORAGE_KEY);
  await expect(row(other, "Gamma Song")).toHaveCount(0);

  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row(other, "Gamma Song")).toBeVisible();
});
