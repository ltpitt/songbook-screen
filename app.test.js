import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseLayout, splitColumns, scrollPosition, parseSongFile } from "./app.js";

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
