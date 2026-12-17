import assert from "node:assert/strict";
import { test } from "node:test";
import { joinLibraries, mergeLibraries, parseSyncFile, recordChanges, syncFile } from "../sync.js";

const song = (id, title, updatedAt, extra = {}) => ({ id, title, content: `${title} words`, ...(updatedAt ? { updatedAt } : {}), ...extra });
const library = (songs, setlists = [], deleted = {}) => ({ songs, setlists, deleted: { songs: {}, setlists: {}, ...deleted } });
const titles = merged => merged.songs.map(entry => entry.title);

test("a save stamps the songs and setlists it changed, and remembers the ones it removed", () => {
  const before = library([song("a", "Alpha"), song("b", "Beta")], [{ id: "s", name: "Gig", songIds: ["a", "b"] }]);
  const stored = recordChanges(new Map(), before, 0).stored;

  const after = library([song("a", "Alpha"), { ...song("c", "Gamma") }], [{ id: "s", name: "Gig", songIds: ["a"] }]);
  after.songs[0].transpose = 2;
  const { stored: next, changed } = recordChanges(stored, after, 1000);
  assert.equal(changed, true);
  assert.deepEqual(after.songs.map(entry => entry.updatedAt), [1000, 1000]);
  assert.equal(after.setlists[0].updatedAt, 1000);
  assert.deepEqual(after.deleted.songs, { b: 1000 });

  // Saving the same again changes nothing.
  assert.equal(recordChanges(next, after, 2000).changed, false);
  assert.deepEqual(after.songs.map(entry => entry.updatedAt), [1000, 1000]);

  // A song that comes back, as after Undo, is new again and no longer deleted.
  const undone = library([...after.songs, song("b", "Beta")], after.setlists, after.deleted);
  recordChanges(next, undone, 3000);
  assert.equal(undone.songs[2].updatedAt, 3000);
  assert.deepEqual(undone.deleted.songs, {});
});

test("the newest version of a song wins, whichever device has it", () => {
  const phone = library([song("a", "Alpha on the phone", 200), song("b", "Beta", 100)]);
  const laptop = library([song("a", "Alpha on the laptop", 300), song("c", "Gamma", 50)]);
  assert.deepEqual(titles(mergeLibraries(phone, laptop)), ["Alpha on the laptop", "Beta", "Gamma"]);
  assert.deepEqual(titles(mergeLibraries(laptop, phone)), ["Alpha on the laptop", "Gamma", "Beta"]);
});

test("a deletion removes the song everywhere, unless the song was changed after it", () => {
  const remote = library([song("a", "Alpha", 100), song("b", "Beta", 100)]);
  const local = library([song("b", "Beta", 100)], [], { songs: { a: 200 } });
  const merged = mergeLibraries(local, remote);
  assert.deepEqual(titles(merged), ["Beta"]);
  assert.deepEqual(merged.deleted.songs, { a: 200 });

  // Edited on another device after it was deleted here: the edit is kept.
  const edited = library([song("a", "Alpha edited", 300)]);
  const kept = mergeLibraries(local, edited);
  assert.deepEqual(titles(kept), ["Beta", "Alpha edited"]);
  assert.deepEqual(kept.deleted.songs, {});
});

test("setlists merge the same way and only point at songs that are still there", () => {
  const local = library([song("a", "Alpha", 1), song("b", "Beta", 1)], [{ id: "s", name: "Gig", songIds: ["a", "b"], updatedAt: 500 }], { songs: { b: 600 } });
  const remote = library([song("a", "Alpha", 1), song("b", "Beta", 1)], [{ id: "s", name: "Old name", songIds: ["b"], updatedAt: 400 }, { id: "t", name: "Rehearsal", songIds: ["a"], updatedAt: 450 }]);
  const merged = mergeLibraries(local, remote);
  assert.deepEqual(merged.setlists.map(set => [set.name, set.songIds]), [["Gig", ["a"]], ["Rehearsal", ["a"]]]);
});

test("merging is the same in either order and changes nothing the second time", () => {
  const one = library([song("a", "Alpha", 300), song("b", "Beta", 100)], [{ id: "s", name: "Gig", songIds: ["a"], updatedAt: 10 }], { songs: { c: 400 } });
  const two = library([song("a", "Alpha old", 200), song("c", "Gamma", 300), song("d", "Delta", 50)], [], { setlists: { s: 5 } });
  const sorted = merged => JSON.stringify({ ...merged, songs: [...merged.songs].sort((x, y) => x.id.localeCompare(y.id)) });
  const merged = mergeLibraries(one, two);
  assert.equal(sorted(merged), sorted(mergeLibraries(two, one)));
  assert.deepEqual(mergeLibraries(merged, two), merged);
  assert.deepEqual(mergeLibraries(merged, merged), merged);
});

test("a device's first sync takes in identical songs and setlists instead of doubling them", () => {
  const drive = library([song("x", "Alpha", 100, { transpose: 2 }), song("y", "Beta", 100)], [{ id: "p", name: "Gig", songIds: ["x", "y"], updatedAt: 100 }]);
  // The same songs, made separately on this device, plus one of its own and one that differs.
  const device = library([song("a", "Alpha"), song("b", "Beta"), song("c", "Gamma"), { ...song("d", "Beta"), content: "other words" }],
    [{ id: "s", name: "Gig", songIds: ["a", "b"] }, { id: "t", name: "Practice", songIds: ["c", "a"] }]);
  const merged = mergeLibraries(joinLibraries(device, drive), drive);
  assert.deepEqual(merged.songs.map(entry => [entry.id, entry.title]), [["x", "Alpha"], ["y", "Beta"], ["c", "Gamma"], ["d", "Beta"]]);
  // Drive's copy of Alpha is newer than this device's, so its transpose is kept.
  assert.equal(merged.songs[0].transpose, 2);
  assert.deepEqual(merged.setlists.map(set => [set.id, set.name, set.songIds]), [["p", "Gig", ["x", "y"]], ["t", "Practice", ["c", "x"]]]);
});

test("the Drive file holds the library and is checked before it is trusted", () => {
  const original = library([song("a", "Alpha", 100)], [{ id: "s", name: "Gig", songIds: ["a"], updatedAt: 100 }], { songs: { b: 50 } });
  const text = syncFile(original);
  assert.equal(JSON.parse(text).format, "songbook-screen/sync/v1");
  assert.deepEqual(parseSyncFile(text), original);
  for (const bad of ["", "not json", JSON.stringify({ format: "other", songs: [] }), JSON.stringify({ format: "songbook-screen/sync/v1", songs: "x" })]) {
    assert.throws(() => parseSyncFile(bad), /not a Songbook Screen library/, bad);
  }
  // Damaged entries are left out, not the whole file.
  const partial = parseSyncFile(JSON.stringify({ format: "songbook-screen/sync/v1", songs: [{ id: "a", title: "A", content: "" }, { id: 3 }], setlists: [{ id: "s" }] }));
  assert.deepEqual(partial, library([{ id: "a", title: "A", content: "" }]));
});
