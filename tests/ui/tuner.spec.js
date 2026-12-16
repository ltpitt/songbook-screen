import { expect, test } from "@playwright/test";
import { library, open } from "./helpers.js";

// Stands in for the microphone: a steady, string-like tone that goes through the browser's
// real sound pipeline. window.mic lets a test retune it and see whether it is still in use.
const microphone = (page, hertz) => page.addInitScript(frequency => {
  // Defined on the prototype: WebKit ignores an assignment to navigator.mediaDevices.
  Object.defineProperty(MediaDevices.prototype, "getUserMedia", { configurable: true, value: async () => {
    const context = new AudioContext(), oscillator = context.createOscillator(), gain = context.createGain();
    const output = context.createMediaStreamDestination();
    oscillator.type = "sawtooth";
    oscillator.frequency.value = frequency;
    gain.gain.value = 0.3;
    oscillator.connect(gain).connect(output);
    oscillator.start();
    window.mic = { oscillator, track: output.stream.getTracks()[0] };
    return output.stream;
  } });
}, hertz);

test("the tuner plays each string's note, in the tuning the song names", async ({ page }) => {
  await page.addInitScript(() => {
    window.tones = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...when) { window.tones.push(Number(this.frequency.value.toFixed(2))); return start.apply(this, when); };
  });
  const song = { id: "t", title: "Low Song", content: "Tuning: Eb Ab Db Gb Bb Eb\n\nC  G\nwords" };
  await open(page, "", library({ songs: [song], setlists: [] }));
  const dialog = page.getByRole("dialog", { name: "Tuner" });
  await page.getByRole("button", { name: "Tuner" }).click();
  await expect(dialog.locator("#tuner-tuning")).toHaveText("Standard tuning: E A D G B E");
  await dialog.getByRole("button", { name: "Play A, string 5" }).click();
  await expect(dialog.locator("#tuner-note")).toHaveText("A2");
  await expect(dialog.locator("#tuner-hertz")).toHaveText("110.00 Hz");
  await expect(dialog.locator("#tuner-status")).toHaveText("Match your string to this note");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.goto("./#/song/t");
  await page.getByRole("button", { name: "Tuner" }).click();
  await expect(dialog.locator("#tuner-tuning")).toHaveText("This song’s tuning: Eb Ab Db Gb Bb Eb");
  const string = dialog.getByRole("button", { name: "Play Ab, string 5" });
  await string.click();
  await expect(string).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.locator("#tuner-note")).toHaveText("Ab2");
  await expect(dialog.locator("#tuner-hertz")).toHaveText("103.83 Hz");
  expect(await page.evaluate(() => window.tones)).toEqual([110, 103.83]);

  // Pressing the string again stops its note.
  await string.click();
  await expect(string).toHaveAttribute("aria-pressed", "false");
  await expect(dialog.locator("#tuner-note")).toHaveText("–");
});

test("the tuner hears a string and says how far off it is", async ({ page }) => {
  await microphone(page, 108);
  await open(page);
  await page.getByRole("button", { name: "Tuner" }).click();
  const dialog = page.getByRole("dialog", { name: "Tuner" }), status = dialog.locator("#tuner-status");
  await dialog.getByRole("button", { name: "Listen with the microphone" }).click();

  // 108 Hz is an A string about a third of a semitone flat.
  await expect(status).toHaveText("Too low: tighten the string");
  await expect(dialog.locator("#tuner-note")).toHaveText("A2");
  await expect(dialog.locator("#tuner-hertz")).toHaveText(/^10[78]\.\d Hz$/);
  await expect(dialog.getByRole("button", { name: "Play A, string 5" })).toHaveClass(/heard/);

  await page.evaluate(() => { window.mic.oscillator.frequency.value = 196; });
  await expect(status).toHaveText("In tune");
  await expect(dialog.locator("#tuner-note")).toHaveText("G3");
  await page.evaluate(() => { window.mic.oscillator.frequency.value = 335; });
  await expect(status).toHaveText("Too high: loosen the string");
  await expect(dialog.locator("#tuner-note")).toHaveText("E4");
  // A C lies between the A and D strings, nearer the D.
  await page.evaluate(() => { window.mic.oscillator.frequency.value = 130.81; });
  await expect(status).toHaveText("Too low for the D string: tighten it");
  await expect(dialog.locator("#tuner-note")).toHaveText("C3");

  // Closing the tuner lets go of the microphone.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.mic.track.readyState)).toBe("ended");
});

test("without a microphone the tuner says so and still plays the strings", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(MediaDevices.prototype, "getUserMedia", { configurable: true, value: async () => {
      window.asked = true;
      throw new DOMException("Denied", "NotAllowedError");
    } });
  });
  await open(page);
  await page.getByRole("button", { name: "Tuner" }).click();
  const dialog = page.getByRole("dialog", { name: "Tuner" }), listen = dialog.locator("#tuner-listen");
  await listen.click();
  await expect(dialog.locator("#tuner-help")).toContainText("The microphone could not be used.");
  expect(await page.evaluate(() => window.asked)).toBe(true);
  await expect(listen).toHaveAttribute("aria-pressed", "false");

  const string = dialog.getByRole("button", { name: "Play E, string 6" });
  await string.click();
  await expect(string).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.locator("#tuner-hertz")).toHaveText("82.41 Hz");
});
