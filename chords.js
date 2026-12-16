// Guitar chord diagrams. The fingerings come from the bundled chords-db database; this
// module finds the ones for a chord as it is written in a song, and draws them.
export const CHORDS_URL = "node_modules/@tombatossals/chords-db/lib/guitar.json";

const NOTES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// The open strings, lowest first (E A D G B E), in semitones above C.
const STRINGS = [4, 9, 2, 7, 11, 4];
// How the database files its chords by root note, C first.
const ROOTS = ["C", "Csharp", "D", "Eb", "E", "F", "Fsharp", "G", "Ab", "A", "Bb", "B"];
// The notes of each chord type the database knows, in semitones above the root.
const TONES = {
  major: [0, 4, 7], minor: [0, 3, 7], dim: [0, 3, 6], dim7: [0, 3, 6, 9], aug: [0, 4, 8],
  sus2: [0, 2, 7], sus4: [0, 5, 7], "7sus4": [0, 5, 7, 10], "5": [0, 7],
  "6": [0, 4, 7, 9], "69": [0, 2, 4, 7, 9], m6: [0, 3, 7, 9], m69: [0, 2, 3, 7, 9],
  "7": [0, 4, 7, 10], "7b5": [0, 4, 6, 10], aug7: [0, 4, 8, 10], "7b9": [0, 1, 4, 7, 10], "7#9": [0, 3, 4, 7, 10],
  "9": [0, 2, 4, 7, 10], "9b5": [0, 2, 4, 6, 10], aug9: [0, 2, 4, 8, 10], "9#11": [0, 2, 4, 6, 7, 10],
  "11": [0, 2, 4, 5, 7, 10], "13": [0, 2, 4, 5, 7, 9, 10],
  maj7: [0, 4, 7, 11], maj7b5: [0, 4, 6, 11], "maj7#5": [0, 4, 8, 11],
  maj9: [0, 2, 4, 7, 11], maj11: [0, 2, 4, 5, 7, 11], maj13: [0, 2, 4, 5, 7, 9, 11],
  m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10], m9: [0, 2, 3, 7, 10], m11: [0, 2, 3, 5, 7, 10],
  mmaj7: [0, 3, 7, 11], mmaj7b5: [0, 3, 6, 11], mmaj9: [0, 2, 3, 7, 11], mmaj11: [0, 2, 3, 5, 7, 11],
  add9: [0, 2, 4, 7], madd9: [0, 2, 3, 7],
};
// Other ways songs write those types, once "M" has become "maj" and "min" or "-" has become "m".
const ALIASES = {
  "": "major", maj: "major", m: "minor", "+": "aug", sus: "sus4", "4": "sus4", "2": "sus2", "7sus": "7sus4",
  "+7": "aug7", "7+": "aug7", "7#5": "aug7", "7+5": "aug7", "+9": "aug9", "9#5": "aug9",
  "7-5": "7b5", "7-9": "7b9", "7+9": "7#9", "m7-5": "m7b5", add2: "add9", madd2: "madd9", "6add9": "69",
};

const pitch = (letter, accidental) => (NOTES[letter] + (!accidental ? 0 : "#♯".includes(accidental) ? 1 : 11)) % 12;

// A chord name as its root, type and bass note; null when the type is not one of TONES.
function parseChord(name) {
  const match = /^([A-G])([#b♯♭]?)(.*?)(?:\/([A-G])([#b♯♭]?))?$/.exec(name);
  if (!match) return null;
  const text = match[3].replace(/[()]/g, "").replace(/♯/g, "#").replace(/♭/g, "b")
    .replace(/M(?!aj|in|AJ|IN)/, "maj").toLowerCase().replace(/^(?:min|-)/, "m");
  const type = Object.hasOwn(ALIASES, text) ? ALIASES[text] : text;
  if (!Object.hasOwn(TONES, type)) return null;
  const root = pitch(match[1], match[2]), bass = match[4] ? pitch(match[4], match[5]) : root;
  return { root, type, bass: bass === root ? null : bass, bassName: match[4] ? match[4] + match[5] : "" };
}

// The fret each string is played at, counted from the nut: -1 muted, 0 open.
const played = position => position.frets.map(fret => fret > 0 ? fret + position.baseFret - 1 : fret);

// The database holds a few fingerings with notes from outside their chord; those are left out.
function inChord(position, root, tones) {
  return played(position).every((fret, string) => fret < 0 || tones.includes((STRINGS[string] + fret - root + 12) % 12));
}

// Power chords are not in the database: the root, its fifth and the octave, with the root
// on each of the three lowest strings.
function powerChords(root) {
  return [0, 1, 2].map(string => ({ string, fret: (root - STRINGS[string] + 12) % 12 })).sort((a, b) => a.fret - b.fret).map(({ string, fret }) => {
    const frets = [-1, -1, -1, -1, -1, -1], fingers = [0, 0, 0, 0, 0, 0], octave = string === 2 ? 3 : 2;
    frets.splice(string, 3, ...(fret ? [1, 3, octave + 1] : [0, 2, octave]));
    fingers.splice(string, 3, ...(fret ? [1, 3, 4] : [0, 1, 2]));
    return { frets, fingers, baseFret: fret || 1, barres: [] };
  });
}

// The ways to play a chord, or null when the name is not a chord this module knows.
// `withoutBass` names a bass note that the fingerings leave out.
export function fingerings(db, name) {
  const chord = parseChord(name);
  if (!chord) return null;
  const entries = db.chords[ROOTS[chord.root]] ?? [];
  const from = (entry, tones) => (entry?.positions ?? []).filter(position => inChord(position, chord.root, tones));
  if (chord.bass !== null && (chord.type === "major" || chord.type === "minor")) {
    // The database files a chord over a bass note as "/F#", or "m/F#" when it is minor.
    const overBass = entries.find(entry => {
      const [, minor, letter, accidental] = /^(m?)\/([A-G])([#b]?)$/.exec(entry.suffix) ?? [];
      return letter && (minor ? "minor" : "major") === chord.type && pitch(letter, accidental) === chord.bass;
    });
    const positions = from(overBass, [...TONES[chord.type], (chord.bass - chord.root + 12) % 12]);
    if (positions.length) return { positions, withoutBass: "" };
  }
  const positions = chord.type === "5" ? powerChords(chord.root) : from(entries.find(entry => entry.suffix === chord.type), TONES[chord.type]);
  return { positions, withoutBass: chord.bass === null ? "" : chord.bassName };
}

// A fingering as guitarists write it, lowest string first: "x 3 2 0 1 0".
export function fretText(position) {
  return played(position).map(fret => fret < 0 ? "x" : fret).join(" ");
}

// A fingering as an SVG chord box. Left-handed boxes are mirrored: lowest string on the right.
export function chordDiagram(position, leftHanded = false) {
  const frets = position.frets.map(Number), fingers = position.fingers.map(Number);
  const barres = position.barres.map(Number), baseFret = Number(position.baseFret);
  const x = string => 24 + 14 * (leftHanded ? 5 - string : string), y = fret => 20 + 20 * fret;
  const finger = (string, fret) => fingers[string] > 0
    ? `<text class="finger" x="${x(string)}" y="${y(fret) + 2.9}" text-anchor="middle" font-size="8">${fingers[string]}</text>` : "";
  let marks = "";
  for (const fret of barres) {
    const strings = frets.flatMap((value, string) => value === fret ? [string] : []);
    if (!strings.length) continue;
    marks += `<path class="barre" d="M${x(strings[0])} ${y(fret)}H${x(strings.at(-1))}" stroke="currentColor" stroke-width="11" stroke-linecap="round"/>`
      + finger(strings[0], fret);
  }
  frets.forEach((fret, string) => {
    if (fret < 0) marks += `<path class="muted-string" d="M${x(string) - 3.5} 13.5l7 7m0-7l-7 7" stroke="currentColor" stroke-width="1.4"/>`;
    else if (!fret) marks += `<circle class="open-string" cx="${x(string)}" cy="17" r="3.6" fill="none" stroke="currentColor" stroke-width="1.4"/>`;
    else if (!barres.includes(fret)) marks += `<circle class="dot" cx="${x(string)}" cy="${y(fret)}" r="5.5"/>` + finger(string, fret);
  });
  const grid = [0, 1, 2, 3, 4, 5].map(string => `M${x(string)} 30v80`).join("") + [0, 1, 2, 3, 4].map(fret => `M24 ${30 + 20 * fret}h70`).join("");
  const top = baseFret === 1 ? '<path class="nut" d="M23.5 28.5h71" stroke="currentColor" stroke-width="4"/>'
    : `<text class="base-fret" x="11" y="43" text-anchor="middle" font-size="9">${baseFret}fr</text>`;
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 118 118" fill="currentColor" aria-hidden="true">'
    + `<path d="${grid}" fill="none" stroke="currentColor"/>${top}${marks}</svg>`;
}
