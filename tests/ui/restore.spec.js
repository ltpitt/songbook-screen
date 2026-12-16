import { expect, test } from "@playwright/test";
import { open, stored, storedTitles } from "./helpers.js";

const backupFile = songs => ({
  name: "backup.json", mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify({ format: "songbook-screen/backup/v1", songs })),
});
const backup = backupFile([
  { title: "Alpha Song", content: "C  G\nbackup words", bpm: 120 },
  { title: "Beta Song", content: "Am  F\nsecond song words", genre: "Pop" },
  { title: "Delta Song", content: "new words" },
]);

test("restore asks about a song with different text and follows the answer", async ({ page }) => {
  await open(page, "#/settings");
  await page.setInputFiles("#restore-input", backup);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("“Alpha Song” is already in your library with different text.");
  await dialog.getByRole("button", { name: "Use the backup’s" }).click();

  await expect(page.locator("#restore-status")).toHaveText(
    "Restored 1 song and 0 setlists. 1 already in your library, 1 with missing details filled in. 1 replaced with the backup’s version.");
  const { songs, setlists } = await stored(page);
  expect(songs.map(song => song.title)).toEqual(["Alpha Song", "Beta Song", "Delta Song"]);
  expect(songs[0]).toMatchObject({ id: "a", content: "C  G\nbackup words", bpm: 120, genre: "Rock" });
  expect(songs[1]).toMatchObject({ id: "b", genre: "Pop" });
  // The setlist still points at the same song, now with the backup's text.
  expect(setlists[0].songIds).toEqual(["a", "b"]);
});

test("one answer can cover every remaining song", async ({ page }) => {
  await open(page, "#/settings");
  await page.setInputFiles("#restore-input", backupFile([
    { title: "Alpha Song", content: "alpha from backup" },
    { title: "Beta Song", content: "beta from backup" },
  ]));
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Song 1 of 2.");
  await dialog.getByLabel("Do the same for the remaining songs").check();
  await dialog.getByRole("button", { name: "Keep mine" }).click();

  await expect(page.locator("#restore-status")).toHaveText("Restored 0 songs and 0 setlists. 2 already in your library.");
  expect((await stored(page)).songs.map(song => song.content)).toEqual(["C  G\nfirst song words", "Am  F\nsecond song words"]);
});

test("dismissing the question cancels the restore", async ({ page }) => {
  await open(page, "#/settings");
  await page.setInputFiles("#restore-input", backup);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(page.locator("#restore-status")).toHaveText("Restore cancelled. Your library is unchanged.");
  expect(await storedTitles(page)).toEqual(["Alpha Song", "Beta Song"]);
});
