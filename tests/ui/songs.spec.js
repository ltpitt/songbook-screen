import { expect, test } from "@playwright/test";
import { pdfSource, text } from "../pdf-fixture.js";
import { library, offlineReady, open, row, stored, storedTitles } from "./helpers.js";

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
  await offlineReady(page);
  expect(errors).toEqual([]);
});

test("a deleted song comes back with Undo, in its place and in its setlists", async ({ page }) => {
  const data = library();
  data.setlists[0].songIds = ["a", "b", "a"];
  await open(page, "", data);
  await row(page, "Alpha Song").getByRole("button", { name: /^Delete/ }).click();
  await expect(row(page, "Alpha Song")).toHaveCount(0);
  expect((await stored(page)).setlists[0].songIds).toEqual(["b"]);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Alpha Song")).toBeVisible();
  const saved = await stored(page);
  expect(saved.songs.map(song => song.id)).toEqual(["a", "b"]);
  expect(saved.setlists[0].songIds).toEqual(["a", "b", "a"]);
});

test("a deleted setlist comes back with Undo", async ({ page }) => {
  await open(page, "#/set/s");
  await page.getByRole("button", { name: "Delete setlist" }).click();
  await expect(page).toHaveURL(/#\/sets$/);
  await expect(row(page, "Gig")).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Gig")).toBeVisible();
  const [set] = (await stored(page)).setlists;
  expect(set).toMatchObject({ id: "s", name: "Gig", songIds: ["a", "b"] });
  // Coming back counts as a change, so it also undoes the deletion on synced devices.
  expect(set.updatedAt).toBeGreaterThan(0);
  expect((await stored(page)).deleted.setlists).toEqual({});
});

test("a PDF is imported as text, with its chords over their words", async ({ page }) => {
  await open(page, "#/add");
  const pdf = pdfSource([[text(72, 700, "C"), text(144, 700, "G"), text(72, 680, "hello"), text(144, 680, "world")].join("\n")]);
  await page.setInputFiles("#file-input", { name: "Gamma Song.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect(page.getByLabel("Song title")).toHaveValue("Gamma Song");
  await expect(page.getByLabel("Song text")).toHaveValue(/^C {5,}G\nhello {2,}world$/);
});

test("Add song and New setlist put the cursor in the first field as the screen opens", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Add song" }).click();
  // The local app offers the download search first.
  await expect(page.locator("#download-query")).toBeFocused();

  await page.goto("./#/sets");
  await page.getByRole("button", { name: "New setlist" }).click();
  await expect(page.locator("#setlist-name")).toBeFocused();
  await page.keyboard.type("Friday");
  await expect(page.locator("#setlist-name")).toHaveValue("Friday");
});
