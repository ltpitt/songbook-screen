import assert from "node:assert/strict";
import { test } from "node:test";
import { STANDARD_TUNING, detectPitch, nearestString, noteAt, noteFrequency, songTuning } from "../tuner.js";

// A tone as a microphone would hear it: `harmonics` are the strengths of the fundamental
// and of each overtone above it.
function tone(frequency, sampleRate, harmonics = [1], length = 4096) {
  return Float32Array.from({ length }, (_, i) =>
    0.2 * harmonics.reduce((sum, strength, n) => sum + strength * Math.sin(2 * Math.PI * frequency * (n + 1) * i / sampleRate + n), 0));
}
const cents = (heard, played) => 1200 * Math.log2(heard / played);

test("the pitch of each open string is heard to within two cents, at either common sample rate", () => {
  for (const sampleRate of [44100, 48000]) {
    for (const midi of STANDARD_TUNING) {
      const played = noteFrequency(midi), heard = detectPitch(tone(played, sampleRate, [1, 0.5, 0.3, 0.2]), sampleRate);
      assert.ok(Math.abs(cents(heard, played)) < 2, `${played} Hz at ${sampleRate}: ${heard}`);
    }
  }
});

test("a string whose overtones are louder than its fundamental is not heard an octave up", () => {
  const heard = detectPitch(tone(82.41, 48000, [0.3, 1, 0.6, 0.4]), 48000);
  assert.ok(Math.abs(cents(heard, 82.41)) < 2, String(heard));
});

test("a string that is out of tune is heard where it is", () => {
  const flat = noteFrequency(45) * 2 ** (-30 / 1200);
  assert.deepEqual(noteAt(detectPitch(tone(flat, 48000, [1, 0.4]), 48000)), { midi: 45, name: "A", octave: 2, cents: -30 });
});

test("silence and noise are not taken for a note", () => {
  assert.equal(detectPitch(new Float32Array(4096), 48000), null);
  assert.equal(detectPitch(tone(110, 48000).map(sample => sample / 100), 48000), null);
  let seed = 1;
  const noise = Float32Array.from({ length: 4096 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6);
  assert.equal(detectPitch(noise, 48000), null);
});

test("a frequency is named by its nearest note and how far it is from it", () => {
  assert.deepEqual(noteAt(440), { midi: 69, name: "A", octave: 4, cents: 0 });
  assert.deepEqual(noteAt(82.41), { midi: 40, name: "E", octave: 2, cents: 0 });
  assert.deepEqual(noteAt(noteFrequency(63) * 2 ** (12 / 1200)), { midi: 63, name: "D#", octave: 4, cents: 12 });
  assert.equal(noteFrequency(69), 440);
  assert.equal(noteFrequency(45).toFixed(2), "110.00");
});

test("a song's tuning line sets the strings, each as close to its usual pitch as it can be", () => {
  const names = tuning => tuning.strings.map(string => string.name + string.midi).join(" ");
  assert.equal(names(songTuning("Tuning: Eb Ab Db Gb Bb eb\n\nC  G\nwords")), "Eb39 Ab44 Db49 Gb54 Bb58 Eb63");
  assert.equal(names(songTuning("Song\nTuning: D A D G A D   Capo: 2")), "D38 A45 D50 G55 A57 D62");
  assert.equal(songTuning("Tuning: Eb Ab Db Gb Bb eb").fromSong, true);
  // Without six strings named, the tuning is the standard one.
  for (const text of ["C  G\nwords", "Tuning: Drop D", "Tuning: E A D G", ""]) {
    assert.equal(names(songTuning(text)), "E40 A45 D50 G55 B59 E64", text);
    assert.equal(songTuning(text).fromSong, false);
  }
});

test("a sound is measured against the string it is nearest to", () => {
  const standard = songTuning("").strings, low = songTuning("Tuning: Eb Ab Db Gb Bb Eb").strings;
  assert.deepEqual(nearestString(108, standard), { string: 1, cents: -32 });
  assert.deepEqual(nearestString(noteFrequency(64), standard), { string: 5, cents: 0 });
  // A C between the A and D strings is two semitones short of the D.
  assert.deepEqual(nearestString(noteFrequency(48), standard), { string: 2, cents: -200 });
  // A guitar in standard tuning is a semitone too high for a song tuned down.
  assert.deepEqual(nearestString(noteFrequency(40), low), { string: 0, cents: 100 });
});
