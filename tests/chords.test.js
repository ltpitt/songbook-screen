import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CHORDS_URL, chordDiagram, fingerings, fretText } from "../chords.js";

const db = JSON.parse(readFileSync(new URL(`../${CHORDS_URL}`, import.meta.url), "utf8"));
const shapes = name => fingerings(db, name).positions.map(fretText);

test("a chord has several fingerings, however the song spells its name", () => {
  assert.deepEqual(shapes("C"), ["x 3 2 0 1 0", "3 3 5 5 5 3", "x x 5 5 5 8", "8 10 10 9 8 8"]);
  const spellings = [["Gbm7", "F#m7"], ["C♯m", "C#m"], ["CM7", "Cmaj7"], ["Cmin7", "Cm7"], ["C-", "Cm"], ["Asus", "Asus4"],
    ["A7(#9)", "A7#9"], ["Cm(maj7)", "Cmmaj7"], ["CmM7", "Cmmaj7"], ["C+", "Caug"], ["C7+", "Caug7"]];
  for (const [written, plain] of spellings) {
    assert.ok(shapes(plain).length > 1, plain);
    assert.deepEqual(shapes(written), shapes(plain), written);
  }
  assert.notDeepEqual(shapes("CM7"), shapes("Cm7"));
});

test("a chord over a bass note gets fingerings with that bass, or says the bass is left out", () => {
  const overBass = fingerings(db, "D/F#");
  assert.equal(overBass.withoutBass, "");
  assert.equal(fretText(overBass.positions[0]), "2 0 0 2 3 2");
  assert.deepEqual(fingerings(db, "D/Gb"), overBass);
  // The database has no A minor seventh over G, nor any chord over a bass note on Bb.
  for (const [written, plain, bass] of [["Am7/G", "Am7", "G"], ["Bb/D", "Bb", "D"]]) {
    assert.deepEqual(fingerings(db, written), { positions: fingerings(db, plain).positions, withoutBass: bass });
  }
});

test("power chords are worked out, the lowest on the neck first", () => {
  assert.deepEqual(shapes("E5"), ["0 2 2 x x x", "x x 2 4 5 x", "x 7 9 9 x x"]);
  assert.deepEqual(shapes("Bb5"), ["x 1 3 3 x x", "6 8 8 x x x", "x x 8 10 11 x"]);
});

test("database fingerings that hold a note from outside the chord are left out", () => {
  // The database's fourth Bb6 is x 13 11 11 10 x, with a Db and a Gb; all of its Emadd9 are a fret too high.
  assert.equal(db.chords.Bb.find(chord => chord.suffix === "6").positions.length, 4);
  assert.deepEqual(shapes("Bb6"), ["x 1 3 3 3 3", "6 5 0 0 6 6", "6 8 x 7 8 6"]);
  assert.deepEqual(shapes("Emadd9"), []);
});

test("a name that is not a chord, or a type the database lacks, has no fingerings", () => {
  assert.equal(fingerings(db, "Hm"), null);
  assert.equal(fingerings(db, "C7sus2"), null);
});

test("a diagram marks open and muted strings, draws a barre and names the fret it starts at", () => {
  const count = (svg, name) => svg.split(`class="${name}"`).length - 1;
  const [open, barre] = fingerings(db, "C").positions.map(position => chordDiagram(position));
  assert.deepEqual(["muted-string", "open-string", "dot", "barre", "nut", "base-fret"].map(name => count(open, name)), [1, 2, 3, 0, 1, 0]);
  assert.deepEqual(["muted-string", "open-string", "dot", "barre", "nut", "base-fret"].map(name => count(barre, name)), [0, 0, 3, 1, 0, 1]);
  assert.match(barre, />3fr</);
});

test("a left-handed diagram is the mirror image", () => {
  const position = fingerings(db, "C").positions[0];
  const mutedString = svg => Number(/class="muted-string" d="M([\d.]+)/.exec(svg)[1]) + 3.5;
  const right = mutedString(chordDiagram(position)), left = mutedString(chordDiagram(position, true));
  assert.ok(right < left);
  assert.equal(right + left, 118);
});
