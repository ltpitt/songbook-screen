import { expect } from "@playwright/test";

export const STORAGE_KEY = "songbook-screen/v1";

export const library = (extra = {}) => ({
  songs: [
    { id: "a", title: "Alpha Song", content: "C  G\nfirst song words", genre: "Rock" },
    { id: "b", title: "Beta Song", content: "Am  F\nsecond song words" },
  ],
  setlists: [{ id: "s", name: "Gig", songIds: ["a", "b"] }],
  draft: { id: null, title: "", content: "" }, minFont: "16", backedUp: 0, ...extra,
});

// Opens the app at `hash` with `data` (and any `extra` storage entries) already saved.
// Confirmations are accepted and returned.
export async function open(page, hash = "", data = library(), extra = {}) {
  const dialogs = [];
  page.on("dialog", dialog => { dialogs.push(dialog.message()); dialog.accept(); });
  // Same origin, but not the app, so the data is in place before the app starts.
  await page.goto("styles.css");
  await page.evaluate(entries => { for (const [key, value] of entries) localStorage.setItem(key, value); },
    Object.entries({ [STORAGE_KEY]: JSON.stringify(data), ...extra }));
  await page.goto(`./${hash}`);
  return dialogs;
}

export const row = (page, name) => page.locator("#library-list li", { hasText: name });
export const stored = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
export const storedTitles = async page => (await stored(page)).songs.map(song => song.title);

// Offline setup downloads about 200 files, which can take a while on a busy machine.
export const offlineReady = page => expect(page.locator("#offline-status")).toHaveText("Ready for offline use.", { timeout: 20_000 });
