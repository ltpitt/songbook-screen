import { expect, test } from "@playwright/test";
import { library, open, stored } from "./helpers.js";

// The app's page as served, with the given Google client ID in place of the real one.
const withClientId = async (page, clientId = "test-client.apps.googleusercontent.com") => page.route(url => ["/", "/index.html"].includes(new URL(url).pathname), async route => {
  const response = await route.fetch();
  const html = (await response.text()).replace(/name="google-client-id" content="[^"]*"/, `name="google-client-id" content="${clientId}"`);
  await route.fulfill({ response, body: html });
});

// A stand-in for Google: the sign-in script, which hands out a token at once, and a Drive
// that every page given the same `drive` shares, as devices on one account would.
async function fakeGoogle(page, drive) {
  await page.route("https://accounts.google.com/gsi/client", route => route.fulfill({ contentType: "text/javascript", body: `
    window.google = { accounts: { oauth2: { initTokenClient: config => ({ requestAccessToken: () => {
      window.signIns = (window.signIns || 0) + 1;
      setTimeout(() => config.callback({ access_token: "token-" + window.signIns, expires_in: 3599 }), 10);
    } }) } } };` }));
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, PATCH" };
  await page.route("https://www.googleapis.com/**", async route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (!request.headers().authorization?.startsWith("Bearer token-")) return route.fulfill({ status: 401, headers: cors });
    const json = body => route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify(body) });
    const id = url.pathname.split("/files/")[1];
    if (request.method() === "GET" && !id) return json({ files: [...drive.files.keys()].map(fileId => ({ id: fileId })) });
    if (request.method() === "GET") return drive.files.has(id) ? route.fulfill({ headers: cors, body: drive.files.get(id) }) : route.fulfill({ status: 404, headers: cors });
    if (request.method() === "POST") {
      // A multipart upload: the file's details, then its text.
      const parts = request.postData().split(/\r\n--songbook-[a-z0-9]+(?:--)?/);
      const fileId = `file-${drive.files.size + 1}`;
      drive.files.set(fileId, parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n"));
      return json({ id: fileId });
    }
    drive.files.set(id, request.postData());
    return json({});
  });
}

const driveLibrary = drive => JSON.parse([...drive.files.values()][0]);
const driveTitles = drive => driveLibrary(drive).songs.map(song => song.title).sort();
const titles = async page => (await stored(page)).songs.map(song => song.title).sort();

// One device: its own browser profile, with sync switched on and the shared Drive.
async function device(browser, drive, data) {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, serviceWorkers: "block" });
  const page = await context.newPage();
  await withClientId(page);
  await fakeGoogle(page, drive);
  await open(page, "#/settings", data);
  return page;
}
const connect = async page => {
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.locator("#sync-status")).toHaveText(/^Synced with Google Drive at /);
};

test.use({ serviceWorkers: "block" });

test("two devices end up with the same library, without doubling the songs they share", async ({ browser }) => {
  const drive = { files: new Map() };
  const song = (id, title, content = `${title} words`) => ({ id, title, content });
  const phone = await device(browser, drive, library({ songs: [song("a", "Alpha"), song("b", "Beta")], setlists: [{ id: "s", name: "Gig", songIds: ["a", "b"] }] }));
  await connect(phone);
  expect(driveTitles(drive)).toEqual(["Alpha", "Beta"]);

  // The laptop made its own Alpha, the same song, and has one the phone lacks.
  const laptop = await device(browser, drive, library({ songs: [song("x", "Alpha"), song("c", "Gamma")], setlists: [] }));
  await connect(laptop);
  expect(await titles(laptop)).toEqual(["Alpha", "Beta", "Gamma"]);
  expect(driveTitles(drive)).toEqual(["Alpha", "Beta", "Gamma"]);
  expect((await stored(laptop)).setlists.map(set => set.name)).toEqual(["Gig"]);

  // The phone takes in Gamma with a press on Sync in the library.
  await phone.goto("./#/");
  await phone.getByRole("button", { name: "Sync with Google Drive" }).click();
  await expect(phone.locator("#message")).toHaveText("Synced with Google Drive.");
  await expect.poll(() => titles(phone)).toEqual(["Alpha", "Beta", "Gamma"]);
  await expect(phone.locator("#library-list li")).toHaveCount(3);

  // A song deleted on the laptop goes from Drive by itself, then from the phone.
  await laptop.goto("./#/");
  await laptop.locator("#library-list li", { hasText: "Beta" }).getByRole("button", { name: /Delete/ }).click();
  await expect.poll(() => driveTitles(drive)).toEqual(["Alpha", "Gamma"]);
  await phone.getByRole("button", { name: "Sync with Google Drive" }).click();
  await expect.poll(() => titles(phone)).toEqual(["Alpha", "Gamma"]);
  expect((await stored(phone)).setlists[0].songIds).toEqual(["a"]);

  // The newest edit wins: the phone transposes Alpha, the laptop sees it.
  await phone.goto("./#/song/a");
  await phone.getByRole("button", { name: "Transpose up a semitone" }).click();
  await expect.poll(() => driveLibrary(drive).songs.find(entry => entry.id === "a").transpose).toBe(1);
  await laptop.getByRole("button", { name: "Sync with Google Drive" }).click();
  await expect.poll(async () => (await stored(laptop)).songs.find(entry => entry.id === "a")?.transpose).toBe(1);
});

test("once Google's access runs out, changes wait for a press on Sync", async ({ browser }) => {
  const drive = { files: new Map() };
  const page = await device(browser, drive, library());
  await connect(page);
  // An hour on, Google's access has run out.
  await page.evaluate(() => {
    const token = JSON.parse(sessionStorage.getItem("songbook-screen/sync-token"));
    sessionStorage.setItem("songbook-screen/sync-token", JSON.stringify({ ...token, expiresAt: Date.now() - 1000 }));
  });
  await page.goto("./#/");
  await page.reload();
  await page.locator("#library-list li", { hasText: "Beta" }).getByRole("button", { name: /Delete/ }).click();
  const button = page.getByRole("button", { name: "Sync with Google Drive" });
  await expect(page.locator("#sync-dot")).toBeVisible();
  await expect(button).toHaveAttribute("title", "Google needs you to confirm again: press Sync now.");
  expect(driveTitles(drive)).toEqual(["Alpha Song", "Beta Song"]);

  await button.click();
  await expect.poll(() => driveTitles(drive)).toEqual(["Alpha Song"]);
  // Google's window opened once since the reload, for the press.
  expect(await page.evaluate(() => window.signIns)).toBe(1);
});

test("a file in Drive that is not a library is left alone", async ({ browser }) => {
  const drive = { files: new Map([["file-1", "my shopping list"]]) };
  const page = await device(browser, drive, library());
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.locator("#sync-status")).toHaveText("Sync failed. “Songbook Screen library.json” in your Drive is not a library this app can read, so nothing was changed. Your songs are safe on this device.");
  expect(drive.files.get("file-1")).toBe("my shopping list");
  expect(await titles(page)).toEqual(["Alpha Song", "Beta Song"]);
});

test("when Drive refuses, Settings says Google's reason", async ({ browser }) => {
  const page = await device(browser, { files: new Map() }, library());
  await page.route("https://www.googleapis.com/**", route => route.fulfill({
    status: 403, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type" }, contentType: "application/json",
    body: JSON.stringify({ error: { code: 403, message: "Google Drive API has not been used in project 1 before or it is disabled.", errors: [{ reason: "accessNotConfigured" }] } }),
  }));
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.locator("#sync-status")).toHaveText("Sync failed. The Google Drive API is not turned on in this app's Google Cloud project. Your songs are safe on this device.");
  // A press on Sync in the library says so too.
  await page.goto("./#/");
  await page.getByRole("button", { name: "Sync with Google Drive" }).click();
  await expect(page.locator("#message")).toHaveText("Sync failed. The Google Drive API is not turned on in this app's Google Cloud project.");
});

test("without a Google client ID, Settings says sync is not set up", async ({ page }) => {
  await withClientId(page, "");
  await open(page, "#/settings");
  await expect(page.locator("#sync-status")).toHaveText("Sync is not set up in this copy of the app yet: it needs a Google client ID.");
  await expect(page.getByRole("button", { name: "Connect Google Drive" })).toBeDisabled();
  await page.goto("./#/");
  await expect(page.getByRole("button", { name: "Sync with Google Drive" })).toBeHidden();
});
