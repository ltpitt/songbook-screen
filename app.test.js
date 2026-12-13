import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseLayout, splitColumns, scrollPosition, parseSongFile, wrapSong, wrapChordPair, wrapLine, expandTabs, isTabLine, buildBackup, parseBackup } from "./app.js";

test("fitting chooses the largest readable size and keeps columns in reading order", () => {
  const lines = ["A", "", "  B", "C", "D", "E"];
  const layout = chooseLayout(lines.map(() => 80), 340, 65, 16, 20, 20);
  assert.deepEqual(layout, { fontSize: 20, columns: 3, rows: 2 });
  assert.deepEqual(splitColumns(lines, layout.columns), [["A", ""], ["  B", "C"], ["D", "E"]]);
});

test("fitting honors the minimum size and refuses too-wide or too-tall content", () => {
  assert.deepEqual(chooseLayout([100, 100, 100], 200, 70, 16, 30, 20), { fontSize: 17, columns: 1, rows: 3 });
  assert.equal(chooseLayout([201], 200, 100, 16), null);
  assert.equal(chooseLayout(Array(100).fill(100), 200, 70, 16), null);
  assert.equal(chooseLayout([1], 0, 100, 16), null);
});

test("columns keep a chord line with the lyrics following it", () => {
  const lines = ["C   G", "one", "Am  F", "two", "Dm  G7", "three", "C", "four",
    "F", "five", "G", "six", "C", "seven"];
  const columns = splitColumns(lines, 2);
  assert.deepEqual(columns.map(column => column.length), [6, 8]);
  assert.equal(columns[1][0], "C");
  assert.deepEqual(columns.flat(), lines);
});

test("scroll progression handles elapsed time and clamps at either boundary", () => {
  assert.equal(scrollPosition(10, 30, 0.5, 100), 25);
  assert.equal(scrollPosition(99, 30, 1, 100), 100);
  assert.equal(scrollPosition(10, 30, -1, 100), 10);
  assert.equal(scrollPosition(10, -5, 1, 0), 0);
});

test("TXT and strict v1 JSON import preserve text exactly", () => {
  const text = "  C\tG\nlyric  \n";
  assert.deepEqual(parseSongFile("Song.TXT", text), { title: "Song", content: text });
  assert.deepEqual(parseSongFile("song.json", JSON.stringify({ format: "songbook-screen/v1", title: "Title", content: text })), { title: "Title", content: text });
  for (const bad of [
    "{", "null", "[]",
    JSON.stringify({ format: "songbook-screen/v2", title: "", content: "" }),
    JSON.stringify({ format: "songbook-screen/v1", title: 2, content: "" }),
    JSON.stringify({ format: "songbook-screen/v1", title: "", content: "", extra: true }),
    JSON.stringify({ format: "songbook-screen/v1", title: "" }),
  ]) assert.throws(() => parseSongFile("song.json", bad));
  assert.throws(() => parseSongFile("song.doc", text), /Choose/);
});

test("a chord and lyric pair wraps together, chords staying over their words", () => {
  const chords = "C        D    Em";
  const lyric = "hello my dear one";
  assert.deepEqual(wrapChordPair(chords, lyric, 10),
    [["C", "hello my"], ["D    Em", "dear one"]]);
  // alignment preserved: D over "dear", Em over "one" in the second row
});

test("wrapping never splits a chord at the break column", () => {
  assert.deepEqual(wrapChordPair("Cmaj7  Dsus4", "aaaaaa bbbbbb", 8),
    [["Cmaj7", "aaaaaa"], ["Dsus4", "bbbbbb"]]);
  // an original off-by-one chord offset survives the wrap untouched
  assert.deepEqual(wrapChordPair("Cmaj7 Dsus4", "aaaaaa bbbbbb", 8),
    [["Cmaj7", "aaaaaa"], ["Dsus4", " bbbbbb"]]);
});

test("wrapSong wraps pairs and plain lines but leaves guitar tab untouched", () => {
  const tab = "e|----------------3---------------|";
  const lines = ["[Verse]", "C        D    Em", "hello my dear one", tab, "a plain long lyric line here"];
  assert.deepEqual(wrapSong(lines, 10), [
    "[Verse]",
    "C", "hello my", "D    Em", "dear one",
    tab,
    "a plain", "long lyric", "line here",
  ]);
  assert.ok(isTabLine(tab));
  // chords that fit in the first segment leave no empty rows behind
  assert.deepEqual(wrapSong(["C", "aaaa bbbb cccc"], 5), ["C", "aaaa", "bbbb", "cccc"]);
});

test("short songs pass through wrapSong unchanged apart from tab expansion", () => {
  assert.deepEqual(wrapSong(["C\tG", "la la"], 40), ["C   G", "la la"]);
  assert.equal(expandTabs("ab\tc"), "ab  c");
  assert.deepEqual(wrapLine("word " + "x".repeat(30), 10), ["word", "x".repeat(10), "x".repeat(10), "x".repeat(10)]);
});

test("library backup round-trips every byte of titles and contents", () => {
  const songs = [
    { id: "a", title: " Weird\ttitle · ♯ ", content: "  C\tG\r\nla  la \n\n[Verse]\ne|--3--|\n", duration: 270 },
    { id: "b", title: "", content: "émoji 🎸 and trailing spaces   " },
  ];
  const backup = buildBackup(songs, { minFont: 18 });
  assert.equal(backup.format, "songbook-screen/backup/v1");
  const parsed = parseBackup(JSON.stringify(backup));
  assert.deepEqual(parsed.songs, [
    { title: " Weird\ttitle · ♯ ", content: "  C\tG\r\nla  la \n\n[Verse]\ne|--3--|\n", duration: 270 },
    { title: "", content: "émoji 🎸 and trailing spaces   " },
  ]);
  assert.deepEqual(parsed.settings, { minFont: "18" });
});

test("restore rejects invalid files and import redirects backups to Restore", () => {
  for (const bad of [
    "{", "null", "[]", '{"songs":[]}',
    '{"format":"songbook-screen/backup/v2","songs":[]}',
    '{"format":"songbook-screen/backup/v1","songs":{}}',
    '{"format":"songbook-screen/backup/v1","songs":[{"title":1,"content":""}]}',
  ]) assert.throws(() => parseBackup(bad));
  // out-of-range settings and durations are dropped, songs still restore
  assert.deepEqual(parseBackup('{"format":"songbook-screen/backup/v1","songs":[{"title":"x","content":"y","duration":"fast"}],"settings":{"minFont":"99","speed":"45"}}'),
    { songs: [{ title: "x", content: "y" }], settings: {} });
  assert.throws(() => parseSongFile("b.json", '{"format":"songbook-screen/backup/v1","songs":[]}'), /Restore backup/);
});
