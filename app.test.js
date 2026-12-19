import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseLayout, splitColumns, scrollPosition, scrollDuration, parseSongFile, wrapSong, wrapChordPair, wrapLine, expandTabs, isTabLine, buildBackup, parseBackup, loadBackupUrl, mergeBackup, clickInterval, clickAccent, tapTempo, byName, parseSongLength, setlistLengthSummary, songMeta, resolveEditRoute, decodeRouteId, backupConflicts, transposeChord, transposeLine, transposeSong, songKey, capoFret, chordsInLine, formatVersion } from "./app.js";
import { parseSyncFile, syncFile } from "./sync.js";

test("scroll time follows the song length unless a saved time overrides it", () => {
  assert.equal(scrollDuration({}), 180);
  assert.equal(scrollDuration({ lengthSeconds: 258 }), 258);
  assert.equal(scrollDuration({ lengthSeconds: 1 }), 30);
  assert.equal(scrollDuration({ lengthSeconds: 59_999 }), 1200);
  assert.equal(scrollDuration({ lengthSeconds: 0 }), 180);
  assert.equal(scrollDuration({ lengthSeconds: 258, duration: 180 }), 180);
  assert.equal(scrollDuration({ lengthSeconds: 258, duration: 1201 }), 258);

  const songs = [
    { id: "a", title: "Automatic", content: "A", lengthSeconds: 258 },
    { id: "b", title: "Manual", content: "B", lengthSeconds: 258, duration: 180 },
  ];
  const backup = parseBackup(JSON.stringify(buildBackup(songs, { minFont: 16 })));
  assert.deepEqual(backup.songs.map(song => [song.duration, scrollDuration(song)]), [[undefined, 258], [180, 180]]);
  const synced = parseSyncFile(syncFile({ songs, setlists: [], deleted: {} }));
  assert.deepEqual(synced.songs.map(song => [song.duration, scrollDuration(song)]), [[undefined, 258], [180, 180]]);
});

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
  // So does a chord line that ends in words after its last bar line.
  assert.deepEqual(splitColumns(["one", "|C  |D  | let ring", "two", "three"], 2), [["one"], ["|C  |D  | let ring", "two", "three"]]);
});

test("edit routes target an existing song and retain its exact setlist occurrence", () => {
  const song = { id: "song/a" };
  const songs = [song, { id: "b" }];
  const setlists = [{ id: "set/1", songIds: [song.id, "b", song.id] }];

  assert.deepEqual(resolveEditRoute("#/edit/song%2Fa/set%2F1/3", songs, setlists),
    { song, set: { id: "set/1", index: 2 } });
  assert.deepEqual(resolveEditRoute("#/edit/song%2Fa/set%2F1/2", songs, setlists), { song, set: null });
  assert.deepEqual(resolveEditRoute("#/edit/song%2Fa", songs, setlists), { song, set: null });
  assert.equal(resolveEditRoute("#/edit/missing/set%2F1/1", songs, setlists), null);
  assert.equal(resolveEditRoute("#/edit/%", songs, setlists), null);
});

test("a damaged address decodes to nothing instead of throwing", () => {
  assert.equal(decodeRouteId("song%2Fa"), "song/a");
  assert.equal(decodeRouteId("%E0%A4%A"), null);
});

test("restore loads direct backup links without sharing credentials or referrer", async () => {
  const signal = new AbortController().signal;
  const text = '{"format":"songbook-screen/backup/v1","songs":[{"title":"Canción","content":"Am"}]}';
  const bytes = new TextEncoder().encode(text);
  const split = bytes.indexOf(0xc3) + 1;
  const backup = await loadBackupUrl("https://backup.example/songbook.json", { signal, fetch: async (url, options) => {
    assert.equal(url.href, "https://backup.example/songbook.json");
    assert.deepEqual(options, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split));
      controller.close();
    } }), { headers: { "Content-Type": "text/plain" } });
  } });
  assert.equal(backup.songs[0].title, "Canción");
});

test("restore rejects unsafe URLs before fetching and explains failed or invalid downloads", async () => {
  const fetch = async () => assert.fail("invalid URL was fetched");
  for (const url of ["file:///backup.json", "/backup.json", "https://a:secret@backup.example/"]) {
    await assert.rejects(loadBackupUrl(url, { fetch }), /direct HTTP or HTTPS backup URL/);
  }
  const url = "https://backup.example/songbook.json";
  await assert.rejects(loadBackupUrl(url, { fetch: async () => new Response("Not found", { status: 404 }) }), /HTTP 404/);
  await assert.rejects(loadBackupUrl(url, { fetch: async () => new Response("<html>Sign in</html>") }), /not valid JSON/);
  await assert.rejects(loadBackupUrl(url, { fetch: async () => { throw new TypeError("Blocked"); } }), /CORS.*restore from a file/);
});

test("restore stops reading an oversized online backup", async () => {
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const backup = new ReadableStream({
    pull(controller) { controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(loadBackupUrl("https://backup.example/large.json", { fetch: async () => new Response(backup) }), /10 MiB/);
  assert.equal(cancelled, true);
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
  // bar lines touching the chords do not stop the pair wrapping together
  assert.deepEqual(wrapSong(["|C       |D   |Em", "hello my dear one"], 10), ["|C", "hello my", "|D   |Em", "dear one"]);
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
    { songs: [{ title: "x", content: "y" }], setlists: [], settings: {} });
  assert.throws(() => parseSongFile("b.json", '{"format":"songbook-screen/backup/v1","songs":[]}'), /Restore it from Settings/);
});

test("setlists survive a backup and restore without duplicating anything", () => {
  const songs = [{ id: "a", title: "One", content: "1" }, { id: "b", title: "Two", content: "2" }];
  const setlists = [{ id: "s", name: "Gig", songIds: ["b", "a", "b", "gone"] }];
  const backup = parseBackup(JSON.stringify(buildBackup(songs, { minFont: 16 }, setlists)));
  assert.deepEqual(backup.setlists, [{ name: "Gig", songs: [1, 0, 1] }]);

  let n = 0;
  const fresh = mergeBackup({ songs: [], setlists: [] }, backup, () => `new${n++}`);
  assert.deepEqual(fresh.songs.map(song => song.title), ["One", "Two"]);
  assert.deepEqual(fresh.setlists, [{ id: "new2", name: "Gig", songIds: ["new1", "new0", "new1"] }]);

  // restoring onto the device it came from links existing songs and skips the identical setlist
  const again = mergeBackup({ songs, setlists: [{ id: "s", name: "Gig", songIds: ["b", "a", "b"] }] }, backup, () => "x");
  assert.deepEqual([again.addedSongs, again.skippedSongs, again.addedSets], [0, 2, 0]);
});

test("restore fills in details a song lacks and never replaces the ones it has", () => {
  const mine = [
    { id: "a", title: "One", content: "1", genre: "Folk" },
    { id: "b", title: "Two", content: "2", bpm: 90 },
    { id: "c", title: "Three", content: "3", bpm: 100, lengthSeconds: 200, genre: "Pop", duration: 120, minFont: 18 },
  ];
  const library = { songs: mine, setlists: [] };
  const backup = parseBackup(JSON.stringify({ format: "songbook-screen/backup/v1", songs: [
    { title: "One", content: "1", genre: "Rock", bpm: 120, meter: "3/4", lengthSeconds: 258, duration: 240, minFont: 20 },
    { title: "Two", content: "2", bpm: 140, meter: "6/8" },
    { title: "Three", content: "3", bpm: 60, lengthSeconds: 99, genre: "Jazz", duration: 300, minFont: 12 },
  ] }));
  const merged = mergeBackup(library, backup, () => "new");

  assert.deepEqual(merged.songs, [
    { id: "a", title: "One", content: "1", genre: "Folk", duration: 240, minFont: 20, bpm: 120, meter: "3/4", lengthSeconds: 258 },
    // It already has a tempo, so its 4/4 is a choice, not a gap.
    { id: "b", title: "Two", content: "2", bpm: 90 },
    mine[2],
  ]);
  assert.deepEqual([merged.addedSongs, merged.skippedSongs, merged.filledSongs], [0, 3, 1]);
  assert.deepEqual(library.songs[0], { id: "a", title: "One", content: "1", genre: "Folk" });
});

test("restore asks once about a song whose text differs and follows the answer", () => {
  const library = { songs: [
    { id: "a", title: "One", content: "mine", bpm: 90, genre: "Folk" },
    { id: "b", title: "Twin", content: "x" },
    { id: "c", title: "Twin", content: "y" },
  ], setlists: [] };
  const backup = parseBackup(JSON.stringify({ format: "songbook-screen/backup/v1", songs: [
    { title: "One", content: "theirs", bpm: 120 },
    { title: "One", content: "a third version" },
    { title: "Twin", content: "z" },
  ], setlists: [{ name: "Gig", songs: [0, 2] }] }));
  // Two library songs share the title "Twin", so there is no single song to ask about.
  assert.deepEqual(backupConflicts(library, backup), [{ index: 0, title: "One" }]);

  const ids = () => { let n = 0; return () => `new${n++}`; };
  const both = mergeBackup(library, backup, ids());
  assert.deepEqual(both.songs.map(song => song.content), ["mine", "x", "y", "theirs", "a third version", "z"]);
  assert.deepEqual(both.setlists[0].songIds, ["new0", "new2"]);

  const mine = mergeBackup(library, backup, ids(), { 0: "mine" });
  assert.deepEqual(mine.songs.map(song => song.content), ["mine", "x", "y", "a third version", "z"]);
  assert.deepEqual(mine.setlists[0].songIds, ["a", "new1"]);

  const theirs = mergeBackup(library, backup, ids(), { 0: "backup" });
  assert.deepEqual(theirs.songs[0], { id: "a", title: "One", content: "theirs", bpm: 120, genre: "Folk" });
  assert.deepEqual([theirs.addedSongs, theirs.replacedSongs], [2, 1]);
  assert.deepEqual(theirs.setlists[0].songIds, ["a", "new1"]);
  assert.equal(library.songs[0].content, "mine");
});

test("restore rejects setlists that point outside the backup", () => {
  const song = '{"title":"x","content":"y"}';
  for (const setlists of ['{}', '[{"name":1,"songs":[]}]', '[{"name":"a","songs":[1]}]', '[{"name":"a","songs":["0"]}]']) {
    assert.throws(() => parseBackup(`{"format":"songbook-screen/backup/v1","songs":[${song}],"setlists":${setlists}}`), /setlist/);
  }
});

test("song tempo and meter travel in backups; invalid values are dropped", () => {
  const backup = buildBackup([{ id: "a", title: "A", content: "x", bpm: 74, meter: "6/8" }, { id: "b", title: "B", content: "y", bpm: 12.5, meter: "5/4" }], { minFont: 16 });
  assert.deepEqual(backup.songs, [{ title: "A", content: "x", bpm: 74, meter: "6/8" }, { title: "B", content: "y" }]);
  const parsed = parseBackup('{"format":"songbook-screen/backup/v1","songs":[{"title":"A","content":"x","bpm":"120","meter":"3/4"},{"title":"B","content":"y","bpm":400,"meter":"toString"}]}');
  assert.deepEqual(parsed.songs, [{ title: "A", content: "x", bpm: 120, meter: "3/4" }, { title: "B", content: "y" }]);
  assert.deepEqual(mergeBackup({ songs: [], setlists: [] }, parsed, () => "id").songs[0], { id: "id", title: "A", content: "x", bpm: 120, meter: "3/4" });
});

test("per-song minimum text sizes survive backups; invalid and missing sizes fall back", () => {
  const backup = buildBackup([
    { title: "A", content: "x", minFont: 22 },
    { title: "B", content: "y", minFont: 29 },
    { title: "C", content: "z" },
  ], { minFont: 16 });
  const parsed = parseBackup(JSON.stringify(backup));
  assert.deepEqual(parsed.songs.map(song => song.minFont), [22, undefined, undefined]);
  assert.equal(parsed.settings.minFont, "16");
  assert.equal(mergeBackup({ songs: [], setlists: [] }, parsed, () => "id").songs[0].minFont, 22);
});

test("metronome clicks: 6/8 counts dotted quarters as three eighths, accents mark the bar", () => {
  assert.equal(clickInterval(120, "4/4"), 0.5);
  assert.equal(clickInterval(60, "6/8"), 1 / 3);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(click => clickAccent("6/8", click)), [2, 0, 0, 1, 0, 0]);
  assert.deepEqual([0, 1, 2, 3].map(click => clickAccent("4/4", click)), [2, 0, 0, 0]);
});

test("tap tempo averages recent taps and starts over after a pause", () => {
  assert.equal(tapTempo([1000]), null);
  assert.equal(tapTempo([0, 500, 1000, 1500]), 120);
  assert.equal(tapTempo([0, 400, 5000, 6000, 7000]), 60);
  assert.equal(tapTempo([0, 5000]), null);
  assert.equal(tapTempo([0, 50]), 300);
  assert.equal(tapTempo(Array.from({ length: 20 }, (_, i) => i < 12 ? i * 1000 : 11000 + (i - 11) * 500)), 120);
});

test("song lengths accept m:ss, travel in backups and don't replace scroll time", () => {
  const lengthSeconds = parseSongLength(" 4:18 ");
  assert.equal(lengthSeconds, 258);
  for (const text of ["", "4", "4:60", "4:1", "0:00", "-4:18"]) assert.equal(parseSongLength(text), null);
  const backup = buildBackup([{ title: "One", content: "Am", duration: 180, lengthSeconds }], { minFont: 16 });
  backup.songs.push({ title: "Two", content: "C", lengthSeconds: "240" });
  const parsed = parseBackup(JSON.stringify(backup));
  const merged = mergeBackup({ songs: [], setlists: [] }, parsed, () => crypto.randomUUID());
  assert.deepEqual(merged.songs.map(song => [song.duration, song.lengthSeconds]), [[180, 258], [undefined, undefined]]);
});

test("backups keep a song's genre, trimmed, and drop invalid ones", () => {
  const backup = buildBackup([{ title: "One", content: "Am", genre: "Britpop" }], { minFont: 16 });
  backup.songs.push({ title: "Two", content: "C", genre: "  Indie Rock " }, { title: "Three", content: "G", genre: "x".repeat(61) },
    { title: "Four", content: "D", genre: 7 });
  assert.deepEqual(parseBackup(JSON.stringify(backup)).songs.map(song => song.genre), ["Britpop", "Indie Rock", undefined, undefined]);
});

test("setlist estimates count repeated songs but never use scroll time for missing lengths", () => {
  const song = { lengthSeconds: 258 };
  assert.equal(setlistLengthSummary([song, { duration: 180 }, song]), "Estimated music: 8:36 · 1 song without a length");
  assert.equal(setlistLengthSummary([{}, {}]), "2 songs without a length");
  assert.equal(setlistLengthSummary([]), "");
});

test("song rows show recording length alongside genre and BPM only when available", () => {
  assert.equal(songMeta({ genre: "Rock", bpm: 87, lengthSeconds: 245 }), "Rock · 87 BPM · 4:05");
  assert.equal(songMeta({ lengthSeconds: 65 }), "1:05");
  assert.equal(songMeta({ bpm: 90, duration: 180, lengthSeconds: 0 }), "90 BPM");
  assert.equal(songMeta({ duration: 180 }), "");
});

test("lists sort A–Z ignoring case, accents and a leading The, without touching the original", () => {
  const items = ["the Wall", "Zombie", "Song 10", "angie", "Song 2", "Él", "Bohemian"].map(title => ({ title }));
  assert.deepEqual(byName(items, item => item.title).map(item => item.title),
    ["angie", "Bohemian", "Él", "Song 2", "Song 10", "the Wall", "Zombie"]);
  assert.equal(items[0].title, "the Wall");
});

test("transposing moves roots and bass notes, and the new key decides sharps or flats", () => {
  assert.equal(transposeChord("Am7", 2), "Bm7");
  assert.equal(transposeChord("D/F#", -2), "C/E");
  assert.equal(transposeChord("B", 1), "C");
  assert.equal(transposeChord("C", -1), "B");
  assert.equal(transposeChord("F#m", 1, true), "Gm");
  assert.equal(transposeChord("Ebmaj7/Bb", 3, true), "Gbmaj7/Db");
  assert.equal(transposeChord("A7sus4", 13), "A#7sus4");

  // G down two is F, a flat key, so its fourth chord is Bb and not A#.
  assert.deepEqual(transposeSong(["G  C  D  Em", "words stay as they are"], -2), ["F  Bb C  Dm", "words stay as they are"]);
  // F up one is F sharp: the song had a flat, the new key has none.
  assert.deepEqual(transposeSong(["F  Bb", "A day in the life", "C/E"], 1), ["F# B", "A day in the life", "C#/F"]);
  assert.deepEqual(transposeSong(["Am  F  C  G"], 3), ["Cm  Ab Eb Bb"]);
  const lines = ["C  G"];
  assert.equal(transposeSong(lines, 0), lines);
});

test("the key is the scale that holds most of the chords, minor songs included", () => {
  assert.equal(songKey(["G", "C", "D", "Em"]), 7);
  assert.equal(songKey(["Em7", "G", "Dsus4", "A7sus4"]), 2);
  assert.equal(songKey(["Am", "F", "C", "G"]), 0);
  assert.equal(songKey(["A7", "D7", "E7"]), 9);
  assert.equal(songKey(["Bb", "Eb", "F", "Gm"]), 10);
  assert.equal(songKey([]), 0);
});

test("a capo is suggested only on a fret a guitarist would use", () => {
  assert.deepEqual([-2, -7, -8, 0, 2, 5, 11].map(capoFret), [2, 7, null, null, null, 7, 1]);
});

test("transposed chords stay over their words and only chord lines change", () => {
  assert.equal(transposeLine("Em7        G", 1), "Fm7        G#");
  // A longer name pushes the next chord along only when they would touch.
  assert.equal(transposeLine("A B   C", 1), "A# C  C#");
  assert.equal(transposeLine("| C | G |  N.C.  (x2)", 2), "| D | A |  N.C.  (x2)");
  assert.equal(transposeLine("\tC\tG", 2), "    D   A");
  // A label may lead the line; a sentence that merely ends in chords may not.
  assert.equal(transposeLine("Intro:  C  G  Am", 2), "Intro:  D  A  Bm");
  assert.equal(transposeLine("Verse 2: |: C G :|", 2), "Verse 2: |: D A :|");
  // Bar lines may touch the chords, and what touched still touches.
  assert.equal(transposeLine("A Asus4  A|Em7    |A", 2), "B Bsus4  B|F#m7   |B");
  assert.equal(transposeLine("|G     A   |D   |./.  |", 2), "|A     B   |E   |./.  |");
  // A chord may stand in brackets, and words may follow the last bar line.
  assert.equal(transposeLine("(Am)   C  D  Am    C  (D G)", 2), "(Bm)   D  E  Bm    D  (E A)");
  assert.equal(transposeLine("|G     A   |D   | fade out on D", 2), "|A     B   |E   | fade out on D");
  assert.equal(transposeLine("|G#  | let ring", 1), "|A   | let ring");
  assert.equal(transposeLine("E   C#m   x2", 2), "F#  D#m   x2");
  assert.equal(transposeLine("Am – F (2x)", 2), "Bm – G (2x)");
  // Tab strings, tunings, chord charts with their fingering, and sentences are not chords.
  const plain = ["E|----------------|", "E|3 3 3 3|", "G |D fade out", "Tuning: E A D G B E", "Tuning: E A D G B E   Capo: 2",
    "A      x02220", "Emaj7  021100", "Am7    x-0-2-2-1-3", "A charade", "(repeat)",
    "This makes the chords G major, Am7, Fadd9, and C major.", "I suggest picking the A and D strings, and then up strum.",
    "The only reason that there is the G is to connect the Am and the F so hit 'em quick."];
  for (const line of ["Today is gonna be the day", "A day in the life", "e|--3--2--|", "[Verse 1]", "x2", "", "am  em", "Then she said to me: A", ...plain]) {
    assert.equal(transposeLine(line, 3), line);
  }
});

test("a song's transposition travels in backups, and zero is not stored", () => {
  const songs = [{ id: "a", title: "A", content: "x", transpose: -3 }, { id: "b", title: "B", content: "y", transpose: 0 }, { id: "c", title: "C", content: "z", transpose: 12 }];
  const parsed = parseBackup(JSON.stringify(buildBackup(songs, { minFont: 16 })));
  assert.deepEqual(parsed.songs.map(song => song.transpose), [-3, undefined, undefined]);
});

test("the chords of a line are found where they are written, past labels, marks and tabs", () => {
  assert.deepEqual(chordsInLine("Intro: C  | G/B  N.C. Am"), [{ name: "C", index: 7 }, { name: "G/B", index: 12 }, { name: "Am", index: 22 }]);
  assert.deepEqual(chordsInLine("\tC\tG"), [{ name: "C", index: 1 }, { name: "G", index: 3 }]);
  assert.deepEqual(chordsInLine("|Em7  |A Asus4  A|Em7"),
    [{ name: "Em7", index: 1 }, { name: "A", index: 7 }, { name: "Asus4", index: 9 }, { name: "A", index: 16 }, { name: "Em7", index: 18 }]);
  assert.deepEqual(chordsInLine("(Am)  A7(#9)"), [{ name: "Am", index: 1 }, { name: "A7(#9)", index: 6 }]);
  // The D in the words after the last bar line is left alone.
  assert.deepEqual(chordsInLine("Outro: |G  A  |D  | fade out on D").map(chord => chord.name), ["G", "A", "D"]);
  assert.deepEqual(chordsInLine("A song about C and G"), []);
});

test("a version reads as its release, then how many changes follow it and which commit it is", () => {
  assert.equal(formatVersion("v1.0.0"), "1.0.0");
  assert.equal(formatVersion("v1.0.0-2-g7e978e9"), "1.0.0+2 (7e978e9)");
  assert.equal(formatVersion("v1.0.0-2-g7e978e9-dirty"), "1.0.0+2 (7e978e9, edited)");
  assert.equal(formatVersion("v1.0.0-dirty"), "1.0.0 (edited)");
  // Before the first release there is only the commit.
  assert.equal(formatVersion("7e978e9"), "7e978e9");
  assert.equal(formatVersion("7e978e9-dirty"), "7e978e9 (edited)");
  assert.equal(formatVersion(""), "");
});
