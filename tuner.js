// A guitar tuner: which notes the strings should sound, and which note a microphone hears.

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NOTES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// The open strings, lowest first (E2 A2 D3 G3 B3 E4), as MIDI note numbers: 69 is the A of 440 Hz.
export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64];

export const noteFrequency = midi => 440 * 2 ** ((midi - 69) / 12);

// The note nearest a frequency, and how many cents (hundredths of a semitone) above it the
// frequency is.
export function noteAt(frequency) {
  const exact = 69 + 12 * Math.log2(frequency / 440), midi = Math.round(exact);
  return { midi, name: NAMES[midi % 12], octave: Math.floor(midi / 12) - 1, cents: Math.round((exact - midi) * 100) };
}

// The strings to tune to. A song may name six, lowest first, on a line such as
// "Tuning: Eb Ab Db Gb Bb Eb"; each is taken at the pitch nearest that string's usual one.
export function songTuning(text) {
  const named = /^[ \t]*tuning:[ \t]*((?:[A-Ga-g][#b]?[ \t]+){5}[A-Ga-g][#b]?)(?![^\s])/im.exec(text)?.[1].trim().split(/[ \t]+/);
  const strings = STANDARD_TUNING.map((usual, string) => {
    if (!named) return { midi: usual, name: NAMES[usual % 12] };
    const name = named[string][0].toUpperCase() + named[string].slice(1);
    const pitch = NOTES[name[0]] + (name[1] === "#" ? 1 : name[1] === "b" ? -1 : 0);
    return { midi: usual + ((pitch - usual + 126) % 12) - 6, name };
  });
  return { strings, fromSong: Boolean(named) };
}

// The string a frequency is nearest to, and how many cents above that string's note it is.
// Past 50 cents the sound is a different note, as when a string is still far off or the
// guitar is in another tuning.
export function nearestString(frequency, strings) {
  const offsets = strings.map(string => 1200 * Math.log2(frequency / noteFrequency(string.midi)));
  const string = offsets.reduce((best, offset, index) => Math.abs(offset) < Math.abs(offsets[best]) ? index : best, 0);
  return { string, cents: Math.round(offsets[string]) };
}

// The pitch of a sound in hertz, or null when it is too quiet or has no clear pitch. This is
// the YIN method: a note repeats itself, so the samples differ least from themselves one
// period later. Taking the first period that fits, not the best one, keeps a string with
// loud overtones from being heard an octave up.
export function detectPitch(samples, sampleRate, lowest = 60, highest = 1200) {
  const longest = Math.min(Math.floor(sampleRate / lowest), samples.length >> 1), shortest = Math.floor(sampleRate / highest);
  const size = samples.length - longest;
  let power = 0;
  for (let i = 0; i < size; i++) power += samples[i] * samples[i];
  if (Math.sqrt(power / size) < 0.01) return null;
  // How much the sound differs from itself `lag` samples later, relative to the average so far.
  const difference = new Float32Array(longest + 2).fill(1);
  let total = 0;
  for (let lag = 1; lag <= longest; lag++) {
    let sum = 0;
    for (let i = 0; i < size; i++) {
      const delta = samples[i] - samples[i + lag];
      sum += delta * delta;
    }
    total += sum;
    difference[lag] = total ? sum * lag / total : 1;
  }
  let period = shortest;
  while (period <= longest && difference[period] >= 0.15) period++;
  if (period > longest) return null;
  while (period < longest && difference[period + 1] < difference[period]) period++;
  // The true period lies between samples: fit a curve through the lowest point and its neighbours.
  const before = difference[period - 1], lowestPoint = difference[period], after = difference[period + 1];
  const curve = before - 2 * lowestPoint + after;
  return sampleRate / (period + (curve ? (before - after) / (2 * curve) : 0));
}
