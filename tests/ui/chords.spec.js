import { expect, test } from "@playwright/test";
import { library, open } from "./helpers.js";

test("tapping a chord shows how to play it, and the fingering chosen is remembered", async ({ page }) => {
  await open(page, "#/song/a");
  await expect(page.locator("#song-display .chord")).toHaveText(["C", "G"]);
  // The chords are buttons; each must still sit over the same letter of the words.
  const offset = await page.evaluate(() => {
    const pre = document.querySelector("#song-display pre"), range = document.createRange();
    range.setStart(pre.lastChild, 3);
    range.setEnd(pre.lastChild, 4);
    return range.getBoundingClientRect().left - pre.querySelectorAll(".chord")[1].getBoundingClientRect().left;
  });
  expect(Math.abs(offset)).toBeLessThan(0.5);

  const chord = page.locator("#song-display .chord", { hasText: "C" });
  const dialog = page.getByRole("dialog", { name: "C", exact: true });
  await chord.click();
  await expect(dialog.getByRole("img", { name: "C, fingering 1 of 4" })).toBeVisible();
  await expect(dialog.locator(".chord-frets")).toHaveText("x 3 2 0 1 0");
  await expect(dialog.locator(".chord-diagram .dot")).toHaveCount(3);

  await dialog.getByRole("button", { name: "Next fingering for C" }).click();
  await expect(dialog.locator(".chord-frets")).toHaveText("3 3 5 5 5 3");
  await expect(dialog.locator(".chord-diagram .base-fret")).toHaveText("3fr");

  // Escape closes the diagram only; the song stays open.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/#\/song\/a$/);

  await page.reload();
  await chord.click();
  await expect(dialog.locator(".chord-frets")).toHaveText("3 3 5 5 5 3");
  await dialog.getByRole("button", { name: "All chords in this song" }).click();
  await expect(page.locator("#chord-list h3")).toHaveText(["C", "G"]);
});

test("the Chords button lists every chord of the song, in the key it is shown in", async ({ page }) => {
  const song = { id: "c", title: "Chord Song", content: "Intro: C  F/A  C7sus2\nwords for the chords" };
  await open(page, "#/song/c", library({ songs: [song], setlists: [] }));
  await page.getByRole("button", { name: "Transpose up a semitone" }).click();
  await page.getByRole("button", { name: "Transpose up a semitone" }).click();
  await page.getByRole("button", { name: "Chords in this song" }).click();

  const cards = page.locator("#chord-list .chord-card");
  await expect(cards.locator("h3")).toHaveText(["D", "G/B", "D7sus2"]);
  await expect(cards.nth(0).locator(".chord-frets")).toHaveText("x x 0 2 3 2");
  await expect(cards.nth(1).locator(".chord-frets")).toHaveText("x 2 0 0 3 3");
  await expect(cards.nth(2)).toContainText("The chord library has no fingering for this chord.");

  // A press inside the dialog keeps it open; Close and a press outside it both close it.
  await cards.nth(0).locator(".chord-diagram").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", { name: "Chords in this song" }).click();
  await page.mouse.click(4, 4);
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("a diagram pauses scrolling, and closing it leaves Space to the song", async ({ page }) => {
  const song = { id: "l", title: "Long Song", content: "C  G\nwords\n".repeat(150) };
  await open(page, "#/song/l", library({ songs: [song], setlists: [] }));
  const toggle = page.locator("#scroll-toggle"), dialog = page.getByRole("dialog", { name: "C", exact: true });
  const chord = page.locator("#song-display .chord").first();
  await chord.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-label", "Pause scrolling");
  // The chord is moving, and Playwright's own click would wait for it to hold still.
  await chord.dispatchEvent("click");
  await expect(dialog).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-label", "Start scrolling");
});

test("left-handed diagrams are mirrored, and the choice is kept", async ({ page }) => {
  await open(page, "#/settings");
  await page.getByLabel("Left-handed").check();
  await page.reload();
  await expect(page.getByLabel("Left-handed")).toBeChecked();

  await page.goto("./#/song/a");
  await page.locator("#song-display .chord", { hasText: "C" }).click();
  // C mutes the lowest string, which a left-handed diagram draws on the right.
  const middle = async locator => { const box = await locator.boundingBox(); return box.x + box.width / 2; };
  expect(await middle(page.locator(".chord-diagram .muted-string"))).toBeGreaterThan(await middle(page.locator(".chord-diagram")));
});
