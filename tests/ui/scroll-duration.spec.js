import { expect, test } from "@playwright/test";
import { library, open, stored } from "./helpers.js";

const longText = Array.from({ length: 150 }, (_, i) => `Line ${i + 1}: words that occupy a substantial portion of the screen`).join("\n");
const time = page => page.locator("#duration-value");
const savedSong = async page => (await stored(page)).songs.find(song => song.id === "a");

test("scroll time follows saved length changes until manually adjusted", async ({ page }) => {
  const data = library();
  Object.assign(data.songs[0], { content: longText, lengthSeconds: 258 });
  await open(page, "#/song/a", data);
  await expect(time(page)).toHaveText("4:18");
  expect((await savedSong(page)).duration).toBeUndefined();

  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByLabel("Length", { exact: true }).fill("5:03");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(time(page)).toHaveText("5:03");
  expect((await savedSong(page)).duration).toBeUndefined();
  await page.reload();
  await expect(time(page)).toHaveText("5:03");

  await page.getByRole("button", { name: "More time (slower)" }).click();
  await expect(time(page)).toHaveText("5:18");
  expect((await savedSong(page)).duration).toBe(318);
  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByLabel("Length", { exact: true }).fill("6:20");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(time(page)).toHaveText("5:18");
  await page.reload();
  await expect(time(page)).toHaveText("5:18");
});

test("new songs use the entered length, and clearing it restores the fallback", async ({ page }) => {
  await open(page, "#/add");
  await page.getByLabel("Song title").fill("New song");
  await page.getByLabel("Song text").fill(longText);
  await page.getByLabel("Length", { exact: true }).fill("0:10");
  await page.getByRole("button", { name: "Save to library" }).click();
  await expect(time(page)).toHaveText("0:30");
  await page.getByRole("button", { name: "Less time (faster)" }).click();
  expect((await stored(page)).songs.find(song => song.title === "New song").duration).toBeUndefined();
  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByLabel("Length", { exact: true }).fill("25:00");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(time(page)).toHaveText("20:00");
  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByLabel("Length", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(time(page)).toHaveText("3:00");
});

test("old saved scroll times remain overrides even if they equal the former default", async ({ page }) => {
  const data = library();
  Object.assign(data.songs[0], { content: longText, lengthSeconds: 258, duration: 180 });
  await open(page, "#/song/a", data);
  await expect(time(page)).toHaveText("3:00");
  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByLabel("Length", { exact: true }).fill("6:00");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(time(page)).toHaveText("3:00");
  expect((await savedSong(page)).duration).toBe(180);
});

test("a found length updates the automatic scroll time after saving", async ({ page }) => {
  await page.route("**/api/song-length?*", route => route.fulfill({ json: { lengthSeconds: 245 } }));
  const data = library();
  data.songs[0].content = longText;
  await open(page, "#/song/a", data);
  await page.getByRole("button", { name: "Edit song" }).click();
  await page.getByRole("button", { name: "Find song length online" }).click();
  await expect(page.getByLabel("Length", { exact: true })).toHaveValue("4:05");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(time(page)).toHaveText("4:05");
  expect((await savedSong(page)).duration).toBeUndefined();
});

test("bulk lookup updates existing songs without overwriting manual scroll times", async ({ page }) => {
  await page.route("**/api/song-length?*", route => route.fulfill({ json: { lengthSeconds: 240 } }));
  const data = library();
  Object.assign(data.songs[0], { content: longText, bpm: 100 });
  Object.assign(data.songs[1], { content: longText, bpm: 100, genre: "Rock", duration: 180 });
  await open(page, "#/", data);
  await page.getByRole("button", { name: "Fill missing details" }).click();
  await expect.poll(async () => (await stored(page)).songs.map(song => song.lengthSeconds)).toEqual([240, 240]);
  await page.goto("./#/song/a");
  await expect(time(page)).toHaveText("4:00");
  await page.goto("./#/song/b");
  await expect(time(page)).toHaveText("3:00");
});

for (const manual of [false, true]) {
  test(`a download lookup finishing after save ${manual ? "keeps a manual time" : "updates the automatic time"}`, async ({ page }) => {
    let release, requested = false;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route("**/api/status", route => route.fulfill({ json: { ugpdf: true } }));
    await page.route("**/api/download", route => route.fulfill({
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", title: "Downloaded song", text: longText })}\n`,
    }));
    await page.route("**/api/song-length?*", async route => {
      requested = true;
      await pending;
      await route.fulfill({ json: { lengthSeconds: 245 } });
    });
    await page.route("**/api/genre?*", route => route.fulfill({ json: { genre: null } }));
    await page.route("**/api/bpm?*", route => route.fulfill({ json: { suggested: null } }));
    await open(page, "#/add");
    await page.getByLabel("Download from Ultimate Guitar").fill("Downloaded song");
    await page.getByRole("button", { name: "Download", exact: true }).click();
    await expect.poll(() => requested).toBe(true);
    await page.getByRole("button", { name: "Save to library" }).click();
    await expect(time(page)).toHaveText("3:00");
    if (manual) {
      await page.getByRole("button", { name: "More time (slower)" }).click();
      await expect(time(page)).toHaveText("3:15");
    }
    release();
    await expect.poll(async () => (await stored(page)).songs.find(song => song.title === "Downloaded song")?.lengthSeconds).toBe(245);
    await expect(time(page)).toHaveText(manual ? "3:15" : "4:05");
    await page.reload();
    await expect(time(page)).toHaveText(manual ? "3:15" : "4:05");
  });
}
