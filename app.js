import { CHORDS_URL, chordDiagram, fingerings, fretText } from "./chords.js";
import { detectPitch, nearestString, noteAt, noteFrequency, songTuning } from "./tuner.js";
import { DriveError, FILE_NAME, createLibraryFile, findLibraryFile, loadGoogle, readLibraryFile, requestToken, writeLibraryFile } from "./drive.js";
import { joinLibraries, mergeLibraries, parseSyncFile, recordChanges, storedItems, syncFile } from "./sync.js";

const FORMAT = "songbook-screen/v1";
const BACKUP_FORMAT = "songbook-screen/backup/v1";
const STORAGE_KEY = "songbook-screen/v1";
const LINE_HEIGHT = 1.35;

const CHORD = /^[A-G](?:#|b|♯|♭)?(?:(?:maj|min|dim|aug|sus|add|m)|\d|[#b+()-])*(?:\/[A-G](?:#|b|♯|♭)?)?$/i;

// The words of a line. A bar line is a word of its own even where it touches a chord,
// as in "|Em7" and "A|Em7"; repeat dots stay with their bar line, as in "|:" and ":|".
// So is a bracket around chords, as in "(Am)", but not one inside a name, as in "A7(#9)".
const WORD = /:?\|+:?|\((?=[A-G])|(?:[^\s|:()]|:(?!\|)|\([^\s|()]*\))+|[()]/g;
const BAR = /^:?\|+:?$/;
// A dash against a bar line is guitar tab, as in "E|-----|", whatever the string is called.
const TAB_DASH = /\|[-–~]|[-–~]\|/;

// How many of a line's words, from `first` on, are its chords and marks: all of them, or
// those up to the last bar line when words follow it, as in "|G  A  |D  | fade out".
// Before such words there must be two chords or two bar lines, which a tab string
// written as "E|3 3 3" does not have. 0 when the words are not a line of chords.
function chordRun(words, first, isChord) {
  let end = words.findIndex((word, index) => index >= first && !isChord(word) && !CHORD_FILLER.test(word));
  if (end < 0) end = words.length;
  else {
    while (end > first && !BAR.test(words[end - 1])) end--;
    const run = words.slice(first, end);
    if (run.filter(isChord).length < 2 && run.filter(word => BAR.test(word)).length < 2) return 0;
  }
  return words.slice(first, end).some(isChord) ? end - first : 0;
}

export function isChordLine(line) {
  return !TAB_DASH.test(line) && chordRun(line.match(WORD) ?? [], 0, word => CHORD.test(word)) > 0;
}

export function isTabLine(line) {
  return line.includes("|") && line.includes("--");
}

export function expandTabs(line, tabSize = 4) {
  let result = "";
  for (const char of line) {
    result += char === "\t" ? " ".repeat(tabSize - (result.length % tabSize)) : char;
  }
  return result;
}

// True when cutting before `col` would split a run of non-space characters.
function cutsToken(line, col) {
  return col > 0 && col < line.length && line[col] !== " " && line[col - 1] !== " ";
}

const leadingSpaces = line => line.length - line.replace(/^ +/, "").length;

// Wraps a chord line and its lyric line at the same columns, breaking at
// lyric word boundaries without ever splitting a chord.
export function wrapChordPair(chordLine, lyricLine, maxChars) {
  const rows = [];
  let chords = chordLine, lyric = lyricLine;
  while (Math.max(chords.length, lyric.length) > maxChars) {
    let cut = 0;
    for (let col = Math.min(maxChars, Math.max(chords.length, lyric.length) - 1); col > 0; col--) {
      if ((col >= lyric.length || lyric[col] === " ") && !cutsToken(lyric, col) && !cutsToken(chords, col)) { cut = col; break; }
    }
    if (!cut) {
      cut = maxChars;
      while (cut > 1 && cutsToken(chords, cut)) cut--;
    }
    rows.push([chords.slice(0, cut).trimEnd(), lyric.slice(0, cut).trimEnd()]);
    chords = chords.slice(cut);
    lyric = lyric.slice(cut);
    const trim = Math.min(chords ? leadingSpaces(chords) : Infinity, lyric ? leadingSpaces(lyric) : Infinity);
    if (Number.isFinite(trim) && trim > 0) { chords = chords.slice(trim); lyric = lyric.slice(trim); }
  }
  rows.push([chords.trimEnd(), lyric.trimEnd()]);
  return rows;
}

export function wrapLine(line, maxChars) {
  const rows = [];
  let rest = line;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(" ", maxChars);
    if (cut <= leadingSpaces(rest)) cut = maxChars;
    rows.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^ +/, "");
  }
  rows.push(rest.trimEnd());
  return rows;
}

const NOTES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
// Major keys written with flats (C, F, Bb, Eb, Ab, Db). C has no black notes of its own,
// and the chords songs borrow in it are mostly flat ones, such as Bb.
const FLAT_KEYS = [0, 5, 10, 3, 8, 1];
// Marks that may stand among the chords of a chord line: bar lines, brackets, repeats,
// "N.C.". A repeat count has one or two digits; "x02220" is a fingering.
const CHORD_FILLER = /^(?::?\|+:?|[()]|%|\.?\/\.?|[-–~]+|\*+|N\.?C\.?|\(?x\d{1,2}\)?|\(?\d{1,2}x\)?)$/i;
const isChordName = token => /^[A-G]/.test(token) && CHORD.test(token);
const isTranspose = value => Number.isInteger(value) && Math.abs(value) <= 11;
const pitch = (letter, accidental) => NOTES[letter] + (accidental === "" ? 0 : "#♯".includes(accidental) ? 1 : -1);

// Moves a chord by `steps` semitones: its root and any bass note after a slash.
export function transposeChord(chord, steps, flats = false) {
  return chord.replace(/(^|\/)([A-G])([#b♯♭]?)/g, (_, lead, letter, accidental) =>
    lead + (flats ? FLAT_NAMES : SHARP_NAMES)[(((pitch(letter, accidental) + steps) % 12) + 12) % 12]);
}

// Splits a line of chords into what comes before the first chord, the chords and marks
// themselves, and any words after the last bar line; null for any other line. A short
// label such as "Intro:" or "Verse 2:" may come first; after "Tuning:" the letters are
// strings.
function chordLine(line) {
  const expanded = expandTabs(line), tokens = [...expanded.matchAll(WORD)], words = tokens.map(([word]) => word);
  const first = words.slice(0, 3).findIndex(word => word.endsWith(":") && !CHORD_FILLER.test(word)) + 1;
  if (TAB_DASH.test(expanded) || /^tuning:$/i.test(words[first - 1])) return null;
  const count = chordRun(words, first, isChordName);
  if (!count) return null;
  const chords = tokens.slice(first, first + count), after = tokens[first + count];
  return { lead: expanded.slice(0, chords[0].index), chords, first, tail: after ? expanded.slice(after.index) : "", tailIndex: after?.index };
}

// The chord names in a line of chords, each with its place in the line as written.
export function chordsInLine(line) {
  const parsed = chordLine(line);
  if (!parsed) return [];
  return [...line.matchAll(WORD)].slice(parsed.first, parsed.first + parsed.chords.length)
    .filter(([word]) => isChordName(word)).map(match => ({ name: match[0], index: match.index }));
}

// Transposes a line of chords and leaves every other line alone. Each chord keeps its
// column, so it stays over its syllable; a longer name only pushes the next chord along
// when the two would touch. A bar line and a chord that touched still touch.
export function transposeLine(line, steps, flats = false) {
  const parsed = chordLine(line);
  if (!parsed) return line;
  let out = parsed.lead;
  parsed.chords.forEach((token, position) => {
    const text = isChordName(token[0]) ? transposeChord(token[0], steps, flats) : token[0];
    const previous = parsed.chords[position - 1];
    const gap = previous && token.index > previous.index + previous[0].length ? 1 : 0;
    out = out.padEnd(Math.max(token.index, out.length + gap)) + text;
  });
  return parsed.tail ? out.padEnd(Math.max(parsed.tailIndex, out.length + 1)) + parsed.tail : out;
}

// The major key (0 = C … 11 = B) whose I, IV, V, ii, iii and vi chords cover most of the
// song; a song in a minor key gets its relative major, which is spelled the same way.
// Starting or ending on the home chord breaks ties.
export function songKey(chords) {
  const parsed = chords.map(chord => {
    const [, letter, accidental, rest] = /^([A-G])([#b♯♭]?)(.*)$/.exec(chord);
    return { note: pitch(letter, accidental), minor: /^m(?!aj)/.test(rest) };
  });
  let best = 0, bestScore = -1;
  // Keys with fewer sharps or flats win a tie.
  for (const key of [0, 7, 5, 2, 10, 9, 3, 4, 8, 11, 1, 6]) {
    const degree = chord => (chord.note - key + 12) % 12;
    const fits = chord => (chord.minor ? [2, 4, 9] : [0, 5, 7]).includes(degree(chord));
    const home = chord => chord && degree(chord) === (chord.minor ? 9 : 0);
    const score = parsed.filter(fits).length + (home(parsed[0]) ? 0.5 : 0) + (home(parsed.at(-1)) ? 0.5 : 0);
    if (score > bestScore) { best = key; bestScore = score; }
  }
  return best;
}

// Sharps or flats follow the key the song lands in: Bb in F, F# in D.
export function transposeSong(lines, steps) {
  if (!steps) return lines;
  const chords = lines.flatMap(line => chordLine(line)?.chords.map(([token]) => token).filter(isChordName) ?? []);
  const flats = FLAT_KEYS.includes((((songKey(chords) + steps) % 12) + 12) % 12);
  return lines.map(line => transposeLine(line, steps, flats));
}

// The capo fret that brings the transposed chords back to the original pitch, when
// that fret is a practical one.
export function capoFret(steps) {
  const fret = ((-steps % 12) + 12) % 12;
  return fret >= 1 && fret <= 7 ? fret : null;
}

// A version as Git describes it, for people: "v1.0.0" reads "1.0.0", and a build after a
// release "1.0.0+2 (7e978e9)", two commits on. "edited" marks files changed since.
export function formatVersion(version = "") {
  const release = /^v(\d+\.\d+\.\d+)(?:-(\d+)-g([0-9a-f]+))?(-dirty)?$/.exec(version);
  const commit = /^([0-9a-f]{7,})(-dirty)?$/.exec(version);
  if (!release && !commit) return version;
  const [name, notes] = release ? [release[1] + (release[2] ? `+${release[2]}` : ""), [release[3], release[4] && "edited"]] : [commit[1], [commit[2] && "edited"]];
  const detail = notes.filter(Boolean).join(", ");
  return detail ? `${name} (${detail})` : name;
}

// Display-time wrapping: chord/lyric pairs break together, guitar tab lines
// are never wrapped, everything else word-wraps. The stored text is untouched.
export function wrapSong(lines, maxChars) {
  maxChars = Math.max(8, Math.floor(maxChars));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = expandTabs(lines[i]);
    if (isTabLine(line)) { out.push(line); continue; }
    const next = i + 1 < lines.length ? expandTabs(lines[i + 1]) : null;
    if (next !== null && next.trim() && isChordLine(line) && line.trim() && !isChordLine(next) && !isTabLine(next)) {
      if (Math.max(line.length, next.length) > maxChars) {
        for (const [chords, lyric] of wrapChordPair(line, next, maxChars)) {
          if (chords) out.push(chords);
          if (lyric || !chords) out.push(lyric);
        }
      } else {
        out.push(line, next);
      }
      i++;
      continue;
    }
    if (line.length > maxChars) out.push(...wrapLine(line, maxChars));
    else out.push(line);
  }
  return out;
}

// Widths are measured at the minimum font size; monospace text scales with size.
export function chooseLayout(lineWidths, width, height, minFont, maxFont = 30, gap = 28) {
  if (!lineWidths.length || width <= 0 || height <= 0 || minFont <= 0) return null;
  const widest = lineWidths.reduce((max, value) => Math.max(max, value), 0);
  for (let fontSize = Math.max(minFont, maxFont); fontSize >= minFont; fontSize--) {
    const lineWidth = widest * fontSize / minFont;
    const maxColumns = Math.min(lineWidths.length, Math.floor((width + gap) / (lineWidth + gap)));
    const rows = Math.floor(height / (fontSize * LINE_HEIGHT));
    if (rows < 1 || maxColumns < 1) continue;
    const columns = Math.ceil(lineWidths.length / rows);
    if (columns <= maxColumns) return { fontSize, columns, rows: Math.ceil(lineWidths.length / columns) };
  }
  return null;
}

export function splitColumns(lines, columns) {
  const result = [];
  let start = 0;
  for (let remaining = columns; remaining > 1; remaining--) {
    let end = start + Math.ceil((lines.length - start) / remaining);
    if (end > start + 1 && end < lines.length &&
        isChordLine(lines[end - 1]) && lines[end].trim() && !isChordLine(lines[end])) {
      end--;
    }
    result.push(lines.slice(start, end));
    start = end;
  }
  result.push(lines.slice(start));
  return result;
}

export function scrollPosition(position, speed, elapsedSeconds, maximum) {
  return Math.min(Math.max(0, maximum), Math.max(0, position + Math.max(0, speed) * Math.max(0, elapsedSeconds)));
}

export function parseSongFile(name, text) {
  if (/\.txt$/i.test(name)) return { title: name.replace(/\.txt$/i, ""), content: text };
  if (!/\.json$/i.test(name)) throw new Error("Choose a .txt, .json, or .pdf file.");
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("This JSON file is not valid JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error('JSON must contain only "format", "title", and "content", with format "songbook-screen/v1" and text values.');
  if (data.format === BACKUP_FORMAT) throw new Error("This is a full library backup. Restore it from Settings instead.");
  if (Object.keys(data).sort().join(",") !== "content,format,title" ||
      data.format !== FORMAT || typeof data.title !== "string" || typeof data.content !== "string") {
    throw new Error('JSON must contain only "format", "title", and "content", with format "songbook-screen/v1" and text values.');
  }
  return { title: data.title, content: data.content };
}

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
// A new A–Z sorted copy, ignoring case, accents and a leading "The ".
export function byName(items, nameOf) {
  const key = item => nameOf(item).trim().replace(/^the\s+/i, "");
  return [...items].sort((a, b) => COLLATOR.compare(key(a), key(b)));
}

// In 6/8 the tempo counts dotted quarters, each clicked as three eighths.
export const METERS = { "4/4": { clicks: 4, perBeat: 1 }, "3/4": { clicks: 3, perBeat: 1 }, "6/8": { clicks: 6, perBeat: 3 } };
export const isMeter = meter => typeof meter === "string" && Object.hasOwn(METERS, meter);
export const isBpm = bpm => Number.isInteger(Number(bpm)) && Number(bpm) >= 30 && Number(bpm) <= 300;

export function clickInterval(bpm, meter) {
  return 60 / bpm / (isMeter(meter) ? METERS[meter].perBeat : 1);
}

// 2 = bar start, 1 = second pulse of a 6/8 bar, 0 = other clicks.
export function clickAccent(meter, click) {
  return click === 0 ? 2 : meter === "6/8" && click === 3 ? 1 : 0;
}

// Tempo from tap times (ms): the recent taps, where a pause of over 2 s starts over.
export function tapTempo(times) {
  let start = times.length - 1;
  while (start > 0 && times[start] - times[start - 1] <= 2000 && times.length - start < 8) start--;
  if (start > 0 && times[start] - times[start - 1] > 2000) start++;
  const taps = times.slice(start);
  if (taps.length < 2) return null;
  const bpm = Math.round(60000 / ((taps.at(-1) - taps[0]) / (taps.length - 1)));
  return Math.min(300, Math.max(30, bpm));
}

const isSongLength = value => Number.isSafeInteger(value) && value > 0 && value <= 59_999;
const isScrollDuration = value => Number(value) >= 30 && Number(value) <= 1200;
const isMinFont = value => Number.isInteger(value) && value >= 12 && value <= 28;
const formatSongLength = value => `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
const isGenre = value => typeof value === "string" && value.length > 0 && value.length <= 60 && value.trim() === value;

export function scrollDuration(song) {
  if (isScrollDuration(song?.duration)) return Number(song.duration);
  return isSongLength(song?.lengthSeconds) ? Math.min(1200, Math.max(30, song.lengthSeconds)) : 180;
}

export function songMeta(song) {
  return [
    isGenre(song?.genre) ? song.genre : "",
    isBpm(song?.bpm) ? `${song.bpm} BPM` : "",
    isSongLength(song?.lengthSeconds) ? formatSongLength(song.lengthSeconds) : "",
  ].filter(Boolean).join(" · ");
}

export function parseSongLength(text) {
  const match = /^(\d{1,3}):([0-5]\d)$/.exec(text.trim());
  const seconds = match ? Number(match[1]) * 60 + Number(match[2]) : 0;
  return isSongLength(seconds) ? seconds : null;
}

export function setlistLengthSummary(entries) {
  let seconds = 0, missing = 0;
  for (const song of entries) {
    if (isSongLength(song?.lengthSeconds)) seconds += song.lengthSeconds;
    else missing++;
  }
  const summary = seconds ? [`Estimated music: ${formatSongLength(seconds)}`] : [];
  if (missing) summary.push(`${missing} ${missing === 1 ? "song" : "songs"} without a length`);
  return summary.join(" · ");
}

const songRoute = id => `#/song/${encodeURIComponent(id)}`;
const setRoute = (id, position) => `#/set/${encodeURIComponent(id)}${position ? `/${position}` : ""}`;
const editRoute = (id, set) =>
  `#/edit/${encodeURIComponent(id)}${set ? `/${encodeURIComponent(set.id)}/${set.index + 1}` : ""}`;

// null for a damaged address, so it counts as "not found" instead of stopping the app.
export function decodeRouteId(text) {
  try { return decodeURIComponent(text); } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return null;
  }
}

export function resolveEditRoute(hash, songs, setlists) {
  const match = /^#\/edit\/([^/]+)(?:\/([^/]+)\/([1-9]\d*))?$/.exec(hash);
  if (!match) return null;
  const id = decodeRouteId(match[1]), setId = match[2] && decodeRouteId(match[2]);
  if (id === null || setId === null) return null;
  const song = songs.find(entry => entry.id === id);
  if (!song) return null;
  const index = Number(match[3]) - 1;
  const set = setlists.find(entry => entry.id === setId && entry.songIds[index] === id);
  return { song, set: set ? { id: set.id, index } : null };
}

function songSettings(song) {
  const settings = {};
  if (isScrollDuration(song.duration)) settings.duration = Number(song.duration);
  if (isTranspose(song.transpose) && song.transpose) settings.transpose = song.transpose;
  if (isMinFont(song.minFont)) settings.minFont = song.minFont;
  if (isBpm(song.bpm)) settings.bpm = Number(song.bpm);
  if (isMeter(song.meter)) settings.meter = song.meter;
  if (isSongLength(song.lengthSeconds)) settings.lengthSeconds = song.lengthSeconds;
  const genre = typeof song.genre === "string" ? song.genre.trim() : "";
  if (isGenre(genre)) settings.genre = genre;
  return settings;
}

// Setlists reference songs by their position in the backup's song list,
// because song ids are local to each device.
export function buildBackup(songs, settings, setlists = []) {
  const index = new Map(songs.map((song, i) => [song.id, i]));
  return {
    format: BACKUP_FORMAT,
    exported: new Date().toISOString(),
    songs: songs.map(song => ({ title: song.title, content: song.content, ...songSettings(song) })),
    setlists: setlists.map(set => ({ name: set.name, songs: set.songIds.filter(id => index.has(id)).map(id => index.get(id)) })),
    settings: { minFont: String(settings.minFont) },
  };
}

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("This backup file is not valid JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.format !== BACKUP_FORMAT || !Array.isArray(data.songs)) {
    throw new Error("This is not a Songbook Screen backup file.");
  }
  const songs = data.songs.map(song => {
    if (!song || typeof song !== "object" || typeof song.title !== "string" || typeof song.content !== "string") {
      throw new Error("This backup file contains an invalid song entry.");
    }
    return { title: song.title, content: song.content, ...songSettings(song) };
  });
  const settings = {};
  if (data.settings && typeof data.settings === "object") {
    if (Number(data.settings.minFont) >= 12 && Number(data.settings.minFont) <= 28) settings.minFont = String(data.settings.minFont);
  }
  if (data.setlists !== undefined && !Array.isArray(data.setlists)) throw new Error("This backup file contains invalid setlists.");
  const setlists = (data.setlists || []).map(set => {
    if (!set || typeof set !== "object" || typeof set.name !== "string" || !Array.isArray(set.songs) ||
        !set.songs.every(i => Number.isInteger(i) && i >= 0 && i < songs.length)) {
      throw new Error("This backup file contains an invalid setlist entry.");
    }
    return { name: set.name, songs: [...set.songs] };
  });
  return { songs, setlists, settings };
}

export async function loadBackupUrl(value, { signal, fetch: fetchFile = globalThis.fetch } = {}) {
  const invalidUrl = "Enter a direct HTTP or HTTPS backup URL without a username or password.";
  let url;
  try { url = new URL(value); } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error(invalidUrl);
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error(invalidUrl);

  let response;
  try {
    response = await fetchFile(url, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error("Could not open the URL. Check your connection and that the host allows browser access (CORS), or restore from a file.", { cause: error });
  }
  if (!response.ok) throw new Error(`Could not download the backup (HTTP ${response.status}).`);
  if (!response.body) throw new Error("The URL returned an empty backup.");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let bytes = 0, text = "";
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      bytes += chunk.byteLength;
      if (bytes > 10 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("The online backup exceeds 10 MiB. Download it and restore from a file.");
      }
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  return parseBackup(text + decoder.decode());
}

// A backup song competes with a library song when exactly one has its title and the
// text differs. Each library song is contested once; further versions are simply added.
function rivals(library, backup) {
  const found = new Map(), taken = new Set();
  backup.songs.forEach((song, index) => {
    const named = library.songs.filter(entry => entry.title === song.title);
    if (named.length !== 1 || named[0].content === song.content || taken.has(named[0].id)) return;
    taken.add(named[0].id);
    found.set(index, named[0].id);
  });
  return found;
}

// The songs to ask about, by their position in the backup.
export function backupConflicts(library, backup) {
  return [...rivals(library, backup).keys()].map(index => ({ index, title: backup.songs[index].title }));
}

// Restoring only adds: songs already in the library (same title and text) are
// reused, gaining any details they lack, and a setlist identical to an existing
// one is skipped. For a song from backupConflicts, choices[index] may be "mine"
// (keep the library's text) or "backup" (take the backup's); otherwise both are
// kept. The library passed in is left untouched.
export function mergeBackup(library, backup, newId, choices = {}) {
  const songs = [...library.songs], setlists = [...library.setlists], contested = rivals(library, backup);
  let addedSongs = 0, skippedSongs = 0, filledSongs = 0, replacedSongs = 0, addedSets = 0;
  const ids = backup.songs.map((song, index) => {
    const at = songs.findIndex(entry => entry.title === song.title && entry.content === song.content);
    if (at >= 0) {
      const have = songSettings(songs[at]);
      // A song without its own time signature plays in 4/4, so that only comes along with a tempo.
      const missing = Object.entries(songSettings(song)).filter(([key]) => !(key in have) && !(key === "meter" && "bpm" in have));
      if (missing.length) { songs[at] = { ...songs[at], ...Object.fromEntries(missing) }; filledSongs++; }
      skippedSongs++;
      return songs[at].id;
    }
    const rival = songs.findIndex(entry => entry.id === contested.get(index));
    if (rival >= 0 && choices[index] === "mine") { skippedSongs++; return songs[rival].id; }
    if (rival >= 0 && choices[index] === "backup") {
      songs[rival] = { ...songs[rival], content: song.content, ...songSettings(song) };
      replacedSongs++;
      return songs[rival].id;
    }
    const id = newId();
    songs.push({ id, title: song.title, content: song.content, ...songSettings(song) });
    addedSongs++;
    return id;
  });
  for (const set of backup.setlists) {
    const songIds = set.songs.map(i => ids[i]);
    if (setlists.some(entry => entry.name === set.name && entry.songIds.join("\n") === songIds.join("\n"))) continue;
    setlists.push({ id: newId(), name: set.name, songIds });
    addedSets++;
  }
  return { songs, setlists, addedSongs, skippedSongs, filledSongs, replacedSongs, addedSets };
}

if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const title = $("song-title"), content = $("song-content"), view = $("reading-view"), display = $("song-display");
  const lengthInput = $("song-length"), genreInput = $("song-genre"), bpmField = $("song-bpm");
  const details = {
    length: { input: lengthInput, api: "song-length", reply: "lengthSeconds", field: "lengthSeconds", name: "length", valid: isSongLength,
      fill: value => {
        lengthInput.value = formatSongLength(value);
        const song = activeSong();
        if (song?.lengthSeconds === value) { duration = scrollDuration(song); scheduleRender(); }
      } },
    genre: { input: genreInput, api: "genre", reply: "genre", field: "genre", name: "genre", valid: isGenre,
      fill: value => { genreInput.value = value; } },
    bpm: { input: bpmField, api: "bpm", reply: "suggested", field: "bpm", name: "BPM", valid: isBpm,
      fill: value => { bpm = value; updateTempoControls(); } },
  };
  for (const [id, detail] of Object.entries(details)) {
    Object.assign(detail, { find: $(`song-${id}-find`), status: $(`song-${id}-status`), pending: new Map(), manual: null });
  }
  const minFont = $("min-font");
  let defaultMinFont = minFont.value;
  // savedText is the stored data this tab last read or wrote; capacity is how long this
  // browser lets it grow.
  let savedText = "", capacity = 0;
  let songs = [], currentId = null, playing = false, frame = 0, lastTime = null, scrollValue = 0, messageTimer = 0;
  let renderFrame = 0, fileRequest = 0, viewMode = "home", backedUp = 0, duration = 180, transpose = 0;
  // The chords of the song as shown, in the order they first appear.
  let songChords = [];
  let editSongId = null, downloadedDraft = null;
  let metadataBatch = null, lookupAvailable = false, webOnly = false, webNoticeDismissed = false;
  // A setlist only references songs; currentSet is set while editing or playing one.
  let setlists = [], currentSet = null, homeTab = "songs";
  // Tempo of the current song; null until the user sets one (100 is only shown).
  let bpm = null, meter = "4/4", countIn = false, linkMetronome = false;

  const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  // The unsaved draft is kept twice. Each tab keeps its own for the length of its session,
  // so a reload brings back that tab's text. One more is kept for the whole device, so a
  // draft survives closing the app; a tab with nothing unsaved leaves another tab's there.
  const DRAFT_KEY = "songbook-screen/draft", TAB_KEY = "songbook-screen/tab";
  let tabId = newId(), otherDraft = null;
  // For sync: what each song and setlist was when last stored, and when removed ones were
  // deleted. Each save stamps what it changed (see sync.js).
  let storedEntries = new Map(), deletions = { songs: {}, setlists: {} };
  // Sync with Google Drive, set up by the client ID in index.html. syncState is kept on the
  // device once connected; the access token only for this tab, as it lasts about an hour.
  const GOOGLE_CLIENT_ID = document.querySelector('meta[name="google-client-id"]')?.content.trim() ?? "";
  const SYNC_KEY = "songbook-screen/sync", TOKEN_KEY = "songbook-screen/sync-token";
  const readStored = (storage, key) => { try { return JSON.parse(storage.getItem(key)); } catch { return null; } };
  let syncState = readStored(localStorage, SYNC_KEY), syncToken = readStored(sessionStorage, TOKEN_KEY);
  let syncRun = null, syncAgain = false, syncTimer = 0, syncActivity = "", syncProblem = "", syncWaiting = false;
  try {
    tabId = sessionStorage.getItem(TAB_KEY) || tabId;
    sessionStorage.setItem(TAB_KEY, tabId);
  } catch {}
  const isDraft = draft => Boolean(draft) && typeof draft.title === "string" && typeof draft.content === "string";
  // A draft from another tab that holds text the library does not have.
  function unsavedElsewhere(draft) {
    if (!isDraft(draft) || draft.tab === tabId) return false;
    const song = songs.find(entry => entry.id === draft.id);
    return song ? song.title !== draft.title || song.content !== draft.content : Boolean(draft.title || draft.content);
  }
  const formatDuration = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  // The scroll pace derives from "finish the song in `duration` seconds", so it
  // is identical on every device, at every text size, and adjusts live.
  function currentSpeed() {
    return Math.max(1, (view.scrollHeight - view.clientHeight) / duration);
  }

  function setDuration(value) {
    const next = Math.min(1200, Math.max(30, Math.round(value)));
    if (next === duration) return;
    duration = next;
    const song = songs.find(entry => entry.id === currentId);
    if (song) song.duration = duration;
    $("duration-value").textContent = formatDuration(duration);
    persist();
  }

  // Shifts the chords shown for this song; the saved text keeps its original key.
  function setTranspose(value) {
    transpose = Math.min(11, Math.max(-11, value));
    const song = songs.find(entry => entry.id === currentId);
    if (song && transpose) song.transpose = transpose;
    else if (song) delete song.transpose;
    persist(); scheduleRender();
  }

  // Keeps the screen on while a song is open. Browsers drop the lock when the page is hidden.
  let wakeLock = null;
  function updateWakeLock() {
    const wanted = viewMode === "reader" && !document.hidden;
    if (wanted && !wakeLock) wakeLock = navigator.wakeLock?.request("screen").catch(() => null);
    else if (!wanted && wakeLock) {
      wakeLock.then(lock => lock?.release()).catch(() => {});
      wakeLock = null;
    }
  }

  // A downloaded update waits (updateReady) until no song or edit is open. Then it is told
  // to take over, and once it has (updateWaiting) the page reloads to run the new version.
  // The service worker knows an app that does this by the "activate" message below.
  let updateReady = null, updateWaiting = false;
  // The browser looks for a new version only when the page loads. An app that stays open
  // looks again when it changes screen or is shown, at most once a minute.
  let registered = null, lookedAt = Date.now();
  function lookForUpdate() {
    if (!registered || Date.now() - lookedAt < 60_000) return;
    lookedAt = Date.now();
    registered.update().catch(() => {});
  }
  function applyUpdate() {
    if (!["home", "set", "settings"].includes(viewMode)) return;
    if (updateWaiting) location.reload();
    else if (updateReady) { updateReady.postMessage("activate"); updateReady = null; }
  }

  function setView(mode) {
    document.querySelectorAll(".tool-dialog[open]").forEach(dialog => dialog.close());
    if (viewMode === "add" && mode !== "add") cancelAcquisition();
    const leavingSettings = viewMode === "settings" && mode !== "settings";
    if (leavingSettings) resetRestore();
    viewMode = mode;
    if (mode !== "edit") editSongId = null;
    document.body.classList.toggle("view-home", mode === "home");
    document.body.classList.toggle("view-editor", mode === "add" || mode === "edit");
    document.body.classList.toggle("view-reader", mode === "reader");
    document.body.classList.toggle("view-set", mode === "set");
    document.body.classList.toggle("view-settings", mode === "settings");
    document.body.classList.toggle("in-setlist", mode === "reader" && Boolean(currentSet));
    $("back-library").hidden = mode === "home";
    const backLabel = mode === "set" ? "Setlists" : mode === "edit" ? "Song" : currentSet && mode === "reader" ? "Setlist" : "Library";
    $("back-library").querySelector(".label").textContent = backLabel;
    $("back-library").setAttribute("aria-label", `Back to ${backLabel.toLowerCase()}`);
    $("edit-current").hidden = mode !== "reader";
    $("fullscreen-toggle").hidden = mode !== "reader" || !document.documentElement.requestFullscreen;
    $("settings-button").hidden = mode !== "home";
    $("settings").hidden = mode !== "settings";
    $("fill-setlist-details").hidden = mode !== "set" || !lookupAvailable;
    if (mode === "add" || mode === "edit") updateWorkspace();
    if (mode !== "reader") {
      pause();
      stopMetronome();
      closeMetronome();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
    document.body.classList.remove("topbar-hidden");
    document.title = mode === "reader" ? `${title.value || "Untitled song"} – Songbook Screen`
      : mode === "add" ? "Add a song – Songbook Screen"
      : mode === "edit" ? "Edit song – Songbook Screen"
      : mode === "settings" ? "Settings – Songbook Screen"
      : mode === "set" ? `${setlists.find(set => set.id === currentSet?.id)?.name || "Untitled setlist"} – Songbook Screen` : "Songbook Screen";
    if (mode === "settings") { updateSettingsStatus(); $("settings-heading").focus(); }
    else if (leavingSettings && mode === "home") $("settings-button").focus();
    if (mode === "settings" && GOOGLE_CLIENT_ID) loadGoogle().catch(() => {});
    showSyncStatus();
    syncSoon();
    updateWakeLock();
    applyUpdate();
    lookForUpdate();
    scheduleRender();
  }

  // Shows a library song in the editor and reader.
  function showSong(song) {
    currentId = song.id; title.value = song.title; content.value = song.content;
    minFont.value = isMinFont(song.minFont) ? song.minFont : defaultMinFont;
    resetDetails(song);
    duration = scrollDuration(song);
    transpose = isTranspose(song.transpose) ? song.transpose : 0;
    bpm = isBpm(song.bpm) ? Number(song.bpm) : null;
    meter = isMeter(song.meter) ? song.meter : "4/4";
    updateTempoControls(true);
  }

  // Loads a library song into the reader; false if the user keeps unsaved text instead.
  function loadSong(song) {
    if (song.id === currentId && !isDirty()) return true;
    if (!mayReplace()) return false;
    pause();
    downloadedDraft = null;
    stopMetronome();
    showSong(song);
    persist(); renderLibrary(); resetScroll();
    return true;
  }

  // A button that opens a view can name the field to focus there. The field is focused
  // as the view appears, before anything can be typed elsewhere.
  let focusOnArrival = null;
  function route() {
    const hash = location.hash, previous = currentSet, arrive = focusOnArrival;
    focusOnArrival = null;
    const previousEdit = viewMode === "edit" ? editRoute(editSongId, previous) : null;
    currentSet = null;
    if (hash.startsWith("#/song/")) {
      const id = decodeRouteId(hash.slice("#/song/".length));
      const song = songs.find(entry => entry.id === id);
      if (!song) { location.replace("#/"); return; }
      if (!loadSong(song)) { location.replace(previousEdit || "#/"); return; }
      setView("reader");
    } else if (hash.startsWith("#/set/")) {
      const [rawId, rawPosition] = hash.slice("#/set/".length).split("/");
      const setId = decodeRouteId(rawId);
      const set = setlists.find(entry => entry.id === setId);
      if (!set) { location.replace("#/sets"); return; }
      if (rawPosition === undefined) {
        currentSet = { id: set.id, index: -1 };
        setSetlistPickerOpen(false);
        $("setlist-search").value = "";
        renderSetlist();
        setView("set");
        arrive?.();
        return;
      }
      const index = Number(rawPosition) - 1;
      const song = songs.find(entry => entry.id === set.songIds[index]);
      if (!Number.isInteger(index) || !song) { location.replace(setRoute(set.id)); return; }
      if (!loadSong(song)) { location.replace(previousEdit || setRoute(set.id)); return; }
      // The same song can appear twice; moving between its entries starts it over.
      if (previous?.id === set.id && previous.index !== index) {
        if (playing || countingIn) pauseScroll();
        resetScroll();
      }
      currentSet = { id: set.id, index };
      updateSetlistNav();
      setView("reader");
    } else if (hash === "#/add") {
      if (currentId !== null && !openDraft({ title: "", content: "" })) {
        location.replace(previousEdit || "#/");
        return;
      }
      setView("add");
      arrive?.();
    } else if (hash.startsWith("#/edit/")) {
      const target = resolveEditRoute(hash, songs, setlists);
      if (!target) {
        notify("This song is no longer available to edit.", true);
        location.replace("#/");
        return;
      }
      if (target.song.id !== currentId && !loadSong(target.song)) {
        location.replace(previousEdit || (viewMode === "add" ? "#/add" : "#/"));
        return;
      }
      editSongId = target.song.id;
      currentSet = target.set;
      setView("edit");
    } else if (hash === "#/settings") {
      setView("settings");
    } else {
      const tab = hash === "#/sets" ? "sets" : "songs";
      if (tab !== homeTab) { homeTab = tab; $("library-search").value = ""; }
      renderLibrary();
      setView("home");
    }
  }

  function backTarget() {
    if (viewMode === "set") return "#/sets";
    if (viewMode === "settings" && homeTab === "sets") return "#/sets";
    if (viewMode === "edit") return currentSet ? setRoute(currentSet.id, currentSet.index + 1) : songRoute(editSongId);
    if (viewMode === "reader" && currentSet) return setRoute(currentSet.id);
    return "#/";
  }

  // With `undo`, the message stays longer and offers an Undo button that calls it.
  function notify(text, error = false, undo = null) {
    const message = $("message");
    message.textContent = text;
    if (undo) {
      const button = Object.assign(document.createElement("button"), { type: "button", className: "message-action", textContent: "Undo" });
      button.addEventListener("click", undo);
      message.append(button);
    }
    message.classList.toggle("error", error);
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { message.textContent = ""; }, error ? 10000 : undo ? 8000 : 4000);
  }

  function persist({ library = songs, savedSetlists = setlists, draftId = currentId, defaultFont = defaultMinFont } = {}) {
    try {
      const draft = { tab: tabId, id: draftId, title: title.value, content: content.value, lengthText: lengthInput.value, genreText: genreInput.value, duration, transpose, bpm, meter };
      try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch {}
      const changes = { songs: library, setlists: savedSetlists, deleted: { songs: { ...deletions.songs }, setlists: { ...deletions.setlists } } };
      const { stored, changed } = recordChanges(storedEntries, changes, Date.now());
      const text = JSON.stringify({
        songs: library, setlists: savedSetlists, deleted: changes.deleted, draft: otherDraft && !isDirty() ? otherDraft : draft,
        minFont: defaultFont, backedUp, countIn, linkMetronome
      });
      localStorage.setItem(STORAGE_KEY, text);
      savedText = text;
      storedEntries = stored;
      deletions = changes.deleted;
      if (changed) scheduleSync();
      return true;
    } catch {
      notify("Could not save on this device. Storage may be full or unavailable; keep this page open to avoid losing your text.", true);
      return false;
    }
  }

  // The saved data every open tab shares. The draft is not part of it: each tab keeps its own.
  function readLibrary(saved) {
    if (Array.isArray(saved.songs)) songs = saved.songs.filter(song =>
      song && typeof song.id === "string" && typeof song.title === "string" && typeof song.content === "string");
    if (Array.isArray(saved.setlists)) setlists = saved.setlists
      .filter(set => set && typeof set.id === "string" && typeof set.name === "string" && Array.isArray(set.songIds))
      .map(set => ({ id: set.id, name: set.name, songIds: set.songIds.filter(id => songs.some(song => song.id === id)),
        ...(Number(set.updatedAt) > 0 ? { updatedAt: Number(set.updatedAt) } : {}) }));
    const gone = kind => Object.fromEntries(Object.entries(saved.deleted?.[kind] ?? {}).filter(([, at]) => Number.isFinite(at)));
    deletions = { songs: gone("songs"), setlists: gone("setlists") };
    storedEntries = storedItems({ songs, setlists });
    countIn = saved.countIn === true;
    linkMetronome = saved.linkMetronome === true;
    if (Number(saved.minFont) >= 12 && Number(saved.minFont) <= 28) defaultMinFont = String(saved.minFont);
    if (Number(saved.backedUp) > 0) backedUp = Number(saved.backedUp);
  }

  function restore() {
    try {
      const text = localStorage.getItem(STORAGE_KEY) || "null";
      savedText = text;
      const saved = JSON.parse(text);
      if (!saved || typeof saved !== "object") return;
      readLibrary(saved);
      let draft = saved.draft;
      try {
        // After a reload this tab's own draft comes back, whatever another tab left on the device.
        const own = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null");
        if (isDraft(own)) {
          if (unsavedElsewhere(draft)) otherDraft = draft;
          draft = own;
        }
      } catch {}
      if (isDraft(draft)) {
        title.value = draft.title;
        content.value = draft.content;
        currentId = songs.some(song => song.id === draft.id) ? draft.id : null;
        if (isTranspose(draft.transpose)) transpose = draft.transpose;
        const currentSong = songs.find(song => song.id === currentId) || draft;
        duration = currentId ? scrollDuration(currentSong) : 180;
        const draftHasTempo = isMeter(draft.meter) && (draft.bpm === null || isBpm(draft.bpm));
        const tempo = draftHasTempo ? draft : currentSong;
        lengthInput.value = typeof draft.lengthText === "string" ? draft.lengthText
          : isSongLength(currentSong.lengthSeconds) ? formatSongLength(currentSong.lengthSeconds) : "";
        genreInput.value = typeof draft.genreText === "string" ? draft.genreText : isGenre(currentSong.genre) ? currentSong.genre : "";
        if (isBpm(tempo.bpm)) bpm = Number(tempo.bpm);
        if (isMeter(tempo.meter)) meter = tempo.meter;
      }
      const currentSong = songs.find(song => song.id === currentId);
      minFont.value = isMinFont(currentSong?.minFont) ? currentSong.minFont : defaultMinFont;
    } catch {
      notify("Your saved data could not be read. New changes may not be retained.", true);
    }
  }

  function isDirty() {
    const saved = songs.find(song => song.id === currentId);
    const lengthText = lengthInput.value.trim();
    const savedLength = isSongLength(saved?.lengthSeconds) ? formatSongLength(saved.lengthSeconds) : "";
    if (genreInput.value.trim() !== (isGenre(saved?.genre) ? saved.genre : "")) return true;
    if (bpm !== (isBpm(saved?.bpm) ? Number(saved.bpm) : null) || meter !== (isMeter(saved?.meter) ? saved.meter : "4/4")) return true;
    return lengthText !== savedLength || (saved ? saved.title !== title.value || saved.content !== content.value : Boolean(title.value || content.value));
  }

  function mayReplace() {
    return !isDirty() || confirm("Replace the current unsaved song edits? Save to your library first if you want to keep them.");
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    lastTime = null;
    $("scroll-toggle").innerHTML = '<span aria-hidden="true">▶</span><span class="label">Start scrolling</span>';
    $("scroll-toggle").setAttribute("aria-label", "Start scrolling");
  }

  function pauseScroll() {
    if (countingIn) cancelCountIn(); else pause();
    if (linkMetronome && metro) stopMetronome();
  }

  function animate(time) {
    if (!playing) return;
    if (lastTime !== null) {
      const maximum = view.scrollHeight - view.clientHeight;
      if (Math.abs(view.scrollTop - scrollValue) > 1) scrollValue = view.scrollTop;
      scrollValue = scrollPosition(scrollValue, currentSpeed(), (time - lastTime) / 1000, maximum);
      view.scrollTop = scrollValue;
      if (scrollValue >= maximum) { pauseScroll(); return; }
    }
    lastTime = time;
    frame = requestAnimationFrame(animate);
  }

  function toggleScroll() {
    if (playing || countingIn) { pauseScroll(); return; }
    if ($("scroll-toggle").disabled) return;
    if (countIn) beginCountIn();
    else {
      if (linkMetronome && !metro) startMetronome();
      startScroll();
    }
  }

  function startScroll() {
    if (playing || $("scroll-toggle").disabled) return;
    if (view.scrollTop >= view.scrollHeight - view.clientHeight - 1) view.scrollTop = 0;
    playing = true;
    lastTime = null;
    scrollValue = view.scrollTop;
    $("scroll-toggle").innerHTML = '<span aria-hidden="true">Ⅱ</span><span class="label">Pause scrolling</span>';
    $("scroll-toggle").setAttribute("aria-label", "Pause scrolling");
    frame = requestAnimationFrame(animate);
  }

  // Reset only rewinds; whether scrolling is running stays the user's choice.
  function resetScroll() {
    view.scrollTop = 0;
    view.scrollLeft = 0;
    scrollValue = 0;
  }

  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  // A row is a wide main button plus optional small icon buttons, in the
  // same look as the library list.
  function listRow(label, onOpen, actions = [], meta = "") {
    const item = document.createElement("li"), open = document.createElement("button");
    open.type = "button";
    open.className = "song-load row-button";
    open.append(Object.assign(document.createElement("span"), { className: "row-title", textContent: label }));
    if (meta) {
      const detail = document.createElement("span");
      detail.className = "row-meta";
      detail.textContent = meta;
      open.append(detail);
    }
    open.addEventListener("click", onOpen);
    item.append(open);
    for (const { text, label: actionLabel, onClick, disabled, className = "" } of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `song-delete ${className}`.trim();
      button.textContent = text;
      button.disabled = Boolean(disabled);
      button.setAttribute("aria-label", actionLabel);
      button.addEventListener("click", onClick);
      item.append(button);
    }
    return { item, open };
  }

  // Lists for finding things are shown A–Z; stored order (and setlist play order) is untouched.
  const songTitle = song => song.title || "Untitled song";
  function renderSetlistIndex() {
    const list = $("library-list");
    const filter = $("library-search").value.trim().toLocaleLowerCase();
    const visible = byName(setlists.filter(set => (set.name || "Untitled setlist").toLocaleLowerCase().includes(filter)), set => set.name || "Untitled setlist");
    const empty = $("library-empty");
    empty.hidden = visible.length > 0;
    empty.textContent = setlists.length
      ? "No setlists match your search."
      : "No setlists yet. Choose “New setlist” to line up songs for a gig or rehearsal.";
    for (const set of visible) {
      const name = set.name || "Untitled setlist";
      list.append(listRow(name, () => { location.hash = setRoute(set.id); }, [{
        text: "×", label: `Delete setlist ${name}`, onClick: () => deleteSetlist(set),
      }], plural(set.songIds.length, "song")).item);
    }
  }

  function deleteSetlist(set) {
    if (!confirm(`Delete the setlist "${set.name || "Untitled setlist"}"? Its songs stay in your library.`)) return false;
    const at = setlists.indexOf(set);
    setlists = setlists.filter(entry => entry.id !== set.id);
    const undo = () => {
      if (setlists.some(entry => entry.id === set.id)) return;
      // Songs deleted in the meantime stay deleted.
      const songIds = set.songIds.filter(id => songs.some(song => song.id === id));
      setlists.splice(Math.min(at, setlists.length), 0, { ...set, songIds });
      if (persist()) notify(`Restored the setlist "${set.name || "Untitled setlist"}".`);
      renderLibrary();
    };
    if (persist()) notify("Setlist deleted. Its songs are still in your library.", false, undo);
    renderLibrary();
    return true;
  }

  function renderLibrary() {
    const list = $("library-list");
    list.replaceChildren();
    $("library-count").textContent = songs.length;
    $("setlist-count").textContent = setlists.length;
    const onSets = homeTab === "sets";
    for (const [tab, active] of [["tab-songs", !onSets], ["tab-sets", onSets]]) {
      if (active) $(tab).setAttribute("aria-current", "page"); else $(tab).removeAttribute("aria-current");
    }
    $("add-song").hidden = onSets;
    $("fill-library-details").hidden = onSets || !lookupAvailable;
    $("new-setlist").hidden = !onSets;
    const placeholder = onSets ? "Search your setlists…" : "Search songs or genres…";
    $("library-search").placeholder = placeholder;
    $("library-search").setAttribute("aria-label", placeholder.slice(0, -1));
    updateSettingsStatus();
    if (onSets) { renderSetlistIndex(); return; }
    const filter = $("library-search").value.trim().toLocaleLowerCase();
    const visible = byName(songs.filter(song => songMatches(song, filter)), songTitle);
    const empty = $("library-empty");
    empty.hidden = visible.length > 0;
    empty.textContent = songs.length
      ? "No songs match your search."
      : "No songs yet. Choose “Add song” to download or import your first one.";
    for (const song of visible) {
      const item = document.createElement("li"), load = document.createElement("button"), remove = document.createElement("button");
      load.type = remove.type = "button";
      load.className = "song-load row-button song-detail-row";
      load.append(Object.assign(document.createElement("span"), { className: "row-title", textContent: song.title || "Untitled song" }));
      const meta = songMeta(song);
      if (meta) {
        load.append(Object.assign(document.createElement("span"), { className: "row-meta", textContent: meta }));
      }
      if (song.id === currentId) load.setAttribute("aria-current", "true");
      load.addEventListener("click", () => {
        const target = songRoute(song.id);
        if (location.hash === target) route();
        else location.hash = target;
      });
      remove.className = "song-delete";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Delete ${song.title || "Untitled song"} from library`);
      remove.addEventListener("click", () => {
        const inSets = setlists.filter(set => set.songIds.includes(song.id)).length;
        if (!confirm(`Remove "${song.title || "Untitled song"}" from your library?${inSets ? ` It will also be taken out of ${plural(inSets, "setlist")}.` : ""}`)) return;
        const open = currentId === song.id, edited = open && isDirty();
        const at = songs.indexOf(song);
        const places = setlists.map(set => ({ id: set.id, positions: set.songIds.flatMap((id, position) => id === song.id ? [position] : []) }));
        songs = songs.filter(entry => entry.id !== song.id);
        for (const set of setlists) set.songIds = set.songIds.filter(id => id !== song.id);
        // The editor still holds this song. Only unsaved edits are worth keeping as a draft.
        if (edited) currentId = null;
        else if (open) setDraft({ title: "", content: "" });
        const undo = () => {
          if (songs.some(entry => entry.id === song.id)) return;
          songs.splice(Math.min(at, songs.length), 0, song);
          for (const { id, positions } of places) {
            const set = setlists.find(entry => entry.id === id);
            for (const position of positions) set?.songIds.splice(Math.min(position, set.songIds.length), 0, song.id);
          }
          if (persist()) notify(`Restored "${song.title || "Untitled song"}".`);
          renderLibrary();
        };
        if (persist()) notify(edited ? "Removed from your library. Your unsaved edits are kept as a draft under Add song." : "Removed from your library.", false, undo);
        renderLibrary();
      });
      item.append(load, remove); list.append(item);
    }
  }

  function renderSetlist() {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    if (!set) return;
    if (document.activeElement !== $("setlist-name")) $("setlist-name").value = set.name;
    const entries = set.songIds.map(id => songs.find(song => song.id === id));
    $("setlist-summary").textContent = set.songIds.length ? plural(set.songIds.length, "song") : "No songs yet";
    const lengthSummary = $("setlist-length-summary");
    lengthSummary.textContent = setlistLengthSummary(entries);
    lengthSummary.hidden = !lengthSummary.textContent;
    $("setlist-play").disabled = !set.songIds.length;
    $("setlist-empty").hidden = set.songIds.length > 0;
    const list = $("setlist-songs");
    list.replaceChildren();
    const move = (from, to) => {
      const [id] = set.songIds.splice(from, 1);
      set.songIds.splice(to, 0, id);
      persist(); renderSetlist();
      // Keep focus on the moved song's matching control so repeated moves are easy.
      list.children[to]?.querySelector(from < to ? ".move-down" : ".move-up")?.focus();
    };
    entries.forEach((song, i) => {
      const name = song?.title || "Untitled song";
      const { item, open } = listRow(name, () => { location.hash = setRoute(set.id, i + 1); }, [
        { text: "↑", label: `Move ${name} up`, className: "move-up", disabled: i === 0, onClick: () => move(i, i - 1) },
        { text: "↓", label: `Move ${name} down`, className: "move-down", disabled: i === set.songIds.length - 1, onClick: () => move(i, i + 1) },
        { text: "×", label: `Take ${name} out of this setlist`, onClick: () => {
          set.songIds.splice(i, 1); persist(); renderSetlist(); renderLibrary();
        } },
      ], songMeta(song));
      open.classList.add("song-detail-row");
      open.prepend(Object.assign(document.createElement("span"), { className: "row-num", textContent: i + 1 }));
      list.append(item);
    });
    renderSetlistPicker();
  }

  function setSetlistPickerOpen(open) {
    $("setlist-add-panel").hidden = !open;
    $("setlist-add").setAttribute("aria-expanded", String(open));
    if (open) renderSetlistPicker();
  }

  function renderSetlistPicker() {
    if ($("setlist-add-panel").hidden) return;
    const set = setlists.find(entry => entry.id === currentSet?.id);
    if (!set) return;
    const picker = $("setlist-picker");
    picker.replaceChildren();
    const filter = $("setlist-search").value.trim().toLocaleLowerCase();
    const visible = byName(songs.filter(song => songMatches(song, filter)), songTitle);
    $("setlist-picker-empty").hidden = visible.length > 0;
    $("setlist-picker-empty").textContent = songs.length ? "No songs match your search." : "Your library is empty. Add songs first.";
    for (const song of visible) {
      const name = song.title || "Untitled song";
      const times = set.songIds.filter(id => id === song.id).length;
      const { open } = listRow(name, () => {
        set.songIds.push(song.id); persist(); renderSetlist(); renderLibrary();
        notify(`Added "${name}" as song ${set.songIds.length}.`);
      }, [], times ? (times === 1 ? "In setlist" : `In setlist ×${times}`) : "");
      open.setAttribute("aria-label", `Add ${name} to the setlist`);
      open.prepend(Object.assign(document.createElement("span"), { className: "row-add", textContent: "+" }));
      picker.append(open.parentElement);
    }
  }

  function updateSetlistNav() {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    $("setlist-nav").hidden = $("setlist-hint").hidden = !set;
    if (!set) return;
    const { index } = currentSet, next = songs.find(song => song.id === set.songIds[index + 1]);
    $("setlist-prev").disabled = index <= 0;
    $("setlist-next").disabled = index >= set.songIds.length - 1;
    $("setlist-position").textContent = `${index + 1} / ${set.songIds.length}${next ? ` · Next: ${next.title || "Untitled song"}` : " · Last song"}`;
    updatePageButtons();
  }

  // Page turning, by the page buttons or by Page Down and Page Up. A page is the screen
  // less two lines, so the last lines read stay in view. Past either end of a song in a
  // setlist the page turns to the next or previous song.
  function pageStep() {
    const line = parseFloat(getComputedStyle(display.querySelector("pre") ?? display).lineHeight) || 24;
    return Math.max(view.clientHeight / 2, view.clientHeight - 2 * line);
  }
  function pageState() {
    const set = setlists.find(entry => entry.id === currentSet?.id), index = currentSet?.index ?? 0;
    return {
      atStart: view.scrollTop <= 1, atEnd: view.scrollTop >= view.scrollHeight - view.clientHeight - 1,
      previous: Boolean(set) && index > 0, next: Boolean(set) && index < set.songIds.length - 1,
    };
  }
  // The page slides rather than jumps, so the eye can follow. The browser's own smooth
  // scrolling stops whenever the song is laid out again, as when the top bar hides, so
  // the slide is drawn here. A second press during a slide carries on from its end.
  let slide = null;
  // The slide under way, unless something else has scrolled the song since its last step.
  const sliding = () => slide && Math.abs(view.scrollTop - slide.at) <= 2 ? slide : null;
  function slideTo(target) {
    cancelAnimationFrame(slide?.frame);
    // Scrolling sets the position every frame, so it jumps, as it does for reduced motion.
    if (playing || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      slide = null;
      view.scrollTop = scrollValue = target;
      return;
    }
    const from = view.scrollTop, start = performance.now();
    const step = now => {
      // Anything else that scrolls the song, a hand or a jump to the end, takes over.
      if (!sliding()) { slide = null; return; }
      const progress = Math.min(1, (now - start) / 280);
      view.scrollTop = from + (target - from) * (1 - (1 - progress) ** 3);
      slide.at = view.scrollTop;
      if (progress < 1) slide.frame = requestAnimationFrame(step);
      else slide = null;
    };
    slide = { target, at: from, frame: requestAnimationFrame(step) };
  }
  function turnPage(direction) {
    const { atStart, atEnd } = pageState(), from = sliding()?.target ?? view.scrollTop;
    const max = view.scrollHeight - view.clientHeight;
    if (direction > 0 ? atEnd && from >= max - 1 : atStart && from <= 1) { slide = null; stepSetlist(direction); return; }
    slideTo(Math.min(max, Math.max(0, from + direction * pageStep())));
  }
  function updatePageButtons() {
    if ($("page-buttons").hidden || viewMode !== "reader") return;
    const { atStart, atEnd, previous, next } = pageState();
    $("page-back").disabled = atStart && !previous;
    $("page-forward").disabled = atEnd && !next;
    $("page-back").setAttribute("aria-label", atStart && previous ? "Previous song" : "Previous page");
    $("page-forward").setAttribute("aria-label", atEnd && next ? "Next song" : "Next page");
  }
  // The buttons sit in the bottom corner of the song, above the controls wherever those
  // lie over it, as on phones and in full screen.
  function placePageButtons() {
    if ($("page-buttons").hidden || viewMode !== "reader") return;
    const frame = document.querySelector(".reading-frame").getBoundingClientRect();
    const floor = Math.min(frame.bottom, document.querySelector(".transport").getBoundingClientRect().top);
    const style = $("page-buttons").style;
    style.setProperty("--page-bottom", `${Math.max(8, innerHeight - floor + 12)}px`);
    style.setProperty("--page-right", `${Math.max(8, innerWidth - frame.right + 12)}px`);
    style.setProperty("--page-left", `${Math.max(8, frame.left + 12)}px`);
  }

  function stepSetlist(delta) {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    if (!set) return;
    const index = currentSet.index + delta;
    if (index >= 0 && index < set.songIds.length) location.hash = setRoute(set.id, index + 1);
  }

  function measuredWidths(lines, fontSize) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.font = `${fontSize}px ${getComputedStyle(display).getPropertyValue("--mono")}`;
    const tabWidth = ctx.measureText("    ").width;
    return lines.map(line => {
      let width = 0;
      const parts = line.split("\t");
      parts.forEach((part, index) => {
        if (index && tabWidth) width = (Math.floor(width / tabWidth) + 1) * tabWidth;
        width += ctx.measureText(part).width;
      });
      return width;
    });
  }

  function fillColumns(lines, layout) {
    display.replaceChildren();
    for (const column of splitColumns(lines, layout.columns)) {
      const pre = document.createElement("pre");
      pre.style.fontSize = `${layout.fontSize}px`;
      // Each chord is a button that opens its diagram; the text reads as before.
      column.forEach((line, row) => {
        let end = 0;
        for (const { name, index } of chordsInLine(line)) {
          const button = document.createElement("button");
          button.type = "button"; button.className = "chord"; button.tabIndex = -1; button.textContent = name;
          pre.append(line.slice(end, index), button);
          end = index + name.length;
        }
        pre.append(line.slice(end) + (row < column.length - 1 ? "\n" : ""));
      });
      display.append(pre);
    }
  }

  function updateDurationControl(enabled) {
    $("duration-value").textContent = formatDuration(duration);
    $("duration-down").disabled = $("duration-up").disabled = !enabled;
  }

  function render() {
    // Re-layout must survive mid-song: keep the scroll position and playback.
    const wasPlaying = playing;
    const previousTop = view.scrollTop, previousLeft = view.scrollLeft;
    pause();
    $("reading-title").textContent = (title.value || "Untitled song").toLocaleUpperCase();
    $("font-output").textContent = `${minFont.value} px`;
    $("transpose-value").textContent = transpose > 0 ? `+${transpose}` : transpose < 0 ? `−${-transpose}` : "0";
    const capo = capoFret(transpose);
    $("transpose-label").textContent = capo ? `Transpose (capo ${capo} for the original key)` : "Transpose";
    const hasText = content.value.length > 0;
    $("reader-empty").hidden = hasText;
    display.replaceChildren();
    if (!hasText) {
      songChords = [];
      $("chords-button").disabled = true;
      if (wasPlaying || countingIn) pauseScroll();
      $("layout-status").textContent = "Add a song to begin.";
      $("reading-mode").textContent = "READY TO READ";
      $("reading-detail").textContent = "YOUR SPACE TO PLAY";
      $("scroll-toggle").disabled = $("scroll-reset").disabled = true;
      updateDurationControl(false);
      return;
    }
    const lines = transposeSong(content.value.split(/\r\n|\r|\n/), transpose);
    songChords = [...new Set(lines.flatMap(line => chordsInLine(line).map(chord => chord.name)))];
    $("chords-button").disabled = !songChords.length;
    const style = getComputedStyle(display);
    const gap = parseFloat(style.columnGap) || 0;
    const availableHeight = view.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const widths = measuredWidths(lines, Number(minFont.value));
    let layout = null;
    display.classList.remove("scroll-mode");
    let maxFont = 30;
    while (maxFont >= Number(minFont.value)) {
      layout = chooseLayout(widths, view.clientWidth - 2, availableHeight - 2, Number(minFont.value), maxFont, gap);
      if (!layout) break;
      fillColumns(lines, layout);
      if (view.scrollWidth <= view.clientWidth && view.scrollHeight <= view.clientHeight) break;
      maxFont = layout.fontSize - 1;
      layout = null;
    }
    if (!layout) {
      display.classList.add("scroll-mode");
      const charWidth = measuredWidths(["0"], Number(minFont.value))[0] || 1;
      fillColumns(wrapSong(lines, (view.clientWidth - 2) / charWidth), { columns: 1, fontSize: Number(minFont.value) });
    }
    const verticalScroll = view.scrollHeight > view.clientHeight;
    const horizontalScroll = view.scrollWidth > view.clientWidth;
    $("layout-status").textContent = layout
      ? `Fits on screen · ${layout.columns} ${layout.columns === 1 ? "column" : "columns"} · ${layout.fontSize} px`
      : `Scrolling required${horizontalScroll ? " · scroll sideways for long lines" : ""}.`;
    $("reading-mode").textContent = layout ? "FITS ON SCREEN" : "SCROLLING VIEW";
    $("reading-detail").textContent = layout ? `${layout.columns} ${layout.columns === 1 ? "COLUMN" : "COLUMNS"}` : "SCROLL AT YOUR PACE";
    $("scroll-toggle").disabled = !verticalScroll;
    $("scroll-reset").disabled = !verticalScroll && !horizontalScroll;
    view.scrollTop = previousTop;
    view.scrollLeft = previousLeft;
    scrollValue = view.scrollTop;
    if (wasPlaying && verticalScroll && view.scrollTop < view.scrollHeight - view.clientHeight - 1) startScroll();
    else if (wasPlaying || (countingIn && !verticalScroll)) pauseScroll();
    if (countingIn) showCountIn();
    updateDurationControl(verticalScroll);
    placePageButtons();
    updatePageButtons();
  }

  function scheduleRender() {
    cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(render);
  }

  title.addEventListener("input", () => { Object.values(details).forEach(detailChanged); persist(); scheduleRender(); });
  lengthInput.addEventListener("input", () => { detailChanged(details.length); persist(); });
  genreInput.addEventListener("input", () => { detailChanged(details.genre); persist(); });
  bpmField.addEventListener("input", () => detailChanged(details.bpm));
  bpmField.addEventListener("change", () => {
    if (bpmField.value.trim()) setBpm(Number(bpmField.value));
    else { bpm = null; saveTempo(); updateTempoControls(); }
    bpmField.value = bpm ?? "";
    updateDetailControls();
  });
  content.addEventListener("input", () => { persist(); scheduleRender(); });
  minFont.addEventListener("input", () => {
    const song = songs.find(entry => entry.id === currentId);
    if (song) song.minFont = Number(minFont.value);
    else defaultMinFont = minFont.value;
    persist(); scheduleRender();
  });
  // Press once to step, hold to repeat.
  function stepperHold(button, step) {
    let delay = 0, repeat = 0;
    const stop = () => { clearTimeout(delay); clearInterval(repeat); };
    button.addEventListener("pointerdown", () => {
      step();
      delay = setTimeout(() => { repeat = setInterval(step, 110); }, 450);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach(type => button.addEventListener(type, stop));
    // Keyboard activation arrives as a click with detail 0.
    button.addEventListener("click", event => { if (event.detail === 0) step(); });
  }
  stepperHold($("duration-down"), () => setDuration(duration - 15));
  stepperHold($("duration-up"), () => setDuration(duration + 15));
  stepperHold($("transpose-down"), () => setTranspose(transpose - 1));
  stepperHold($("transpose-up"), () => setTranspose(transpose + 1));
  $("save-song").addEventListener("click", () => {
    const editing = viewMode === "edit";
    if (!editing && viewMode !== "add") return;
    const existing = editing ? songs.find(song => song.id === editSongId) : null;
    if (editing && (!existing || existing.id !== currentId)) {
      notify("This song is no longer available to edit.", true);
      return;
    }
    if (!content.value.length) { notify("Add some song text before saving.", true); return; }
    const lengthSeconds = parseSongLength(lengthInput.value);
    if (lengthInput.value.trim() && lengthSeconds === null) {
      notify("Enter song length as minutes and seconds, like 4:18, or leave it blank.", true);
      lengthInput.focus();
      return;
    }
    const song = existing || downloadedDraft || { id: newId() };
    lengthInput.value = lengthSeconds === null ? "" : formatSongLength(lengthSeconds);
    genreInput.value = genreInput.value.trim();
    const changes = {
      title: title.value, content: content.value,
      duration: isScrollDuration(song.duration) ? Number(song.duration) : undefined, transpose: transpose || undefined,
      lengthSeconds: lengthSeconds ?? undefined, genre: genreInput.value || undefined,
      bpm: bpm ?? undefined, meter: meter === "4/4" ? undefined : meter,
    };
    const updated = { ...song, ...changes };
    const library = existing ? songs.map(entry => entry === existing ? updated : entry) : [updated, ...songs];
    if (!persist({ library, draftId: song.id })) return;
    Object.assign(song, changes);
    if (!existing) songs.unshift(song);
    currentId = song.id;
    duration = scrollDuration(song);
    downloadedDraft = null;
    resetDetails(song);
    renderLibrary();
    if (!editing) cancelAcquisition();
    notify(editing ? "Changes saved." : "Saved to your library.");
    location.replace(editing ? backTarget() : songRoute(song.id));
  });
  $("new-song").addEventListener("click", () => {
    if (viewMode !== "add" || !openDraft({ title: "", content: "" })) return;
    cancelAcquisition();
    title.focus();
  });
  async function readPdf(file) {
    try {
      const { extractPdf } = await import("./pdf-import.js");
      const song = await extractPdf(file);
      if (!song || typeof song.title !== "string" || typeof song.content !== "string") throw new Error("The PDF importer returned invalid song text.");
      return song;
    } catch (error) {
      throw new Error(`Could not import PDF: ${error?.message || String(error)}`);
    }
  }

  // Replaces the open song with a new unsaved one, without asking.
  function setDraft(song) {
    downloadedDraft = null;
    currentId = null; title.value = song.title; content.value = song.content; duration = 180; transpose = 0; bpm = null; meter = "4/4";
    minFont.value = defaultMinFont;
    resetDetails();
    stopMetronome(); updateTempoControls(true);
  }

  function openDraft(song) {
    if (!mayReplace()) return false;
    setDraft(song);
    const saved = persist();
    renderLibrary(); resetScroll(); scheduleRender();
    if (saved && song.warning) notify(song.warning, true);
    return true;
  }

  $("file-input").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || viewMode !== "add") return;
    cancelAcquisition();
    const request = fileRequest;
    try {
      const song = /\.pdf$/i.test(file.name) ? await readPdf(file) : parseSongFile(file.name, await file.text());
      if (request === fileRequest) openDraft(song);
    } catch (error) {
      if (request === fileRequest) notify(error.message || "Could not read this file.", true);
    }
  });
  const STEPS = ["search", "selected", "generate", "read"];
  const STEP_FILL = { search: 12, selected: 35, generate: 55, read: 88 };
  let download = null;

  function cancelAcquisition() {
    fileRequest++;
    download?.abort.abort();
    $("download-progress").hidden = true;
  }

  function progressStep(step, text) {
    const index = STEPS.indexOf(step);
    document.querySelectorAll(".progress-steps li").forEach((item, i) => {
      item.classList.toggle("is-done", i < index);
      item.classList.toggle("is-active", i === index);
      item.classList.remove("is-error");
    });
    if (text) document.querySelector(`.progress-steps [data-step="${step}"]`).textContent = text;
    $("progress-fill").style.width = `${STEP_FILL[step]}%`;
  }

  function progressFinish(state, titleText, note = "") {
    clearInterval(download?.timer);
    const panel = $("download-progress");
    panel.classList.remove("is-running");
    panel.classList.toggle("is-error", state === "error");
    $("progress-title").textContent = titleText;
    $("progress-note").textContent = note;
    $("progress-retry").hidden = state !== "error";
    $("progress-cancel").textContent = "Close";
    if (state === "error") document.querySelector(".progress-steps .is-active")?.classList.replace("is-active", "is-error");
    if (state === "done") {
      document.querySelectorAll(".progress-steps li").forEach(item => { item.classList.remove("is-active"); item.classList.add("is-done"); });
      $("progress-fill").style.width = "100%";
    }
  }

  function setDownloading(active) {
    $("download-button").disabled = active;
    $("download-query").readOnly = active;
    document.querySelectorAll('input[name="download-type"]').forEach(input => { input.disabled = active; });
  }

  function handleProgress(event, query) {
    if (event.step === "search") progressStep("search", "Searching Ultimate Guitar");
    else if (event.step === "selected") {
      $("progress-title").textContent = `Found "${event.title}"`;
      progressStep("selected", `Picked ${event.title}`);
    } else if (event.step === "details") {
      const item = document.querySelector('.progress-steps [data-step="selected"]');
      item.textContent += ` · ${event.kind} · ★${event.rating} · ${event.votes} votes`;
    } else if (event.step === "generate") progressStep("generate", "Getting the song");
    else if (event.step === "retry") {
      $("progress-note").textContent = `Ultimate Guitar didn't respond, so the download is trying again (attempt ${event.attempt} of ${event.attempts}).`;
      $("progress-title").textContent = `Downloading "${query}"`;
      progressStep("search", "Searching Ultimate Guitar");
    }
  }

  async function readEvents(response, onEvent) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) onEvent(JSON.parse(line));
      }
    }
  }

  const activeSong = () => songs.find(song => song.id === currentId) || downloadedDraft;
  const songMatches = (song, filter) => [song.title || "Untitled song", isGenre(song.genre) ? song.genre : ""]
    .some(text => text.toLocaleLowerCase().includes(filter));

  function updateDetailControls() {
    for (const detail of Object.values(details)) {
      detail.find.disabled = Boolean(detail.manual || detail.pending.has(activeSong()) || detail.input.value.trim());
    }
  }

  function detailChanged(detail) {
    detail.manual?.abort();
    detail.manual = null;
    const pending = detail.pending.get(activeSong());
    if (pending) pending.edited = true;
    detail.status.textContent = "";
    updateDetailControls();
  }

  // BPM follows the metronome, which updateTempoControls refreshes.
  function resetDetails(song = {}) {
    for (const detail of Object.values(details)) {
      detail.manual?.abort();
      detail.manual = null;
      detail.status.textContent = "";
    }
    lengthInput.value = isSongLength(song.lengthSeconds) ? formatSongLength(song.lengthSeconds) : "";
    genreInput.value = isGenre(song.genre) ? song.genre : "";
    updateDetailControls();
  }

  async function fetchDetail(detail, name, signal) {
    const response = await fetch(`api/${detail.api}?q=${encodeURIComponent(name)}`, { cache: "no-store", signal });
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new Error(`The local app did not return a ${detail.name}. You can enter it by hand.`);
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `The ${detail.name} lookup failed (${response.status}).`);
    const value = data[detail.reply] ?? null;
    if (value === null || detail.valid(value)) return value;
    throw new Error(`The server returned an invalid ${detail.name}.`);
  }

  for (const detail of Object.values(details)) {
    detail.find.addEventListener("click", async () => {
      if (detail.find.disabled) return;
      const request = new AbortController();
      detail.manual = request;
      detail.status.textContent = "Looking up…";
      updateDetailControls();
      try {
        const value = await fetchDetail(detail, title.value, request.signal);
        if (detail.manual !== request) return;
        if (value === null) {
          detail.status.textContent = detail === details.bpm
            ? "Not found online. Type it here, or open the song and use the metronome’s Tap or Find BPM online list."
            : "Not found online. Type it here.";
        } else {
          detail.fill(value);
          persist();
          detail.status.textContent = "Found. Save to keep it.";
        }
      } catch (error) {
        if (detail.manual === request) detail.status.textContent = error instanceof TypeError ? "Couldn’t reach the local app." : error.message;
      } finally {
        if (detail.manual === request) {
          detail.manual = null;
          updateDetailControls();
        }
      }
    });
  }

  // The draft keeps the same identity if saved while the lookup is in flight.
  async function fillDownloadedDetails(song, lookupTitle) {
    const name = song.title;
    const isKept = () => downloadedDraft === song || songs.includes(song);
    const missing = Object.values(details).filter(detail => !detail.valid(song[detail.field]) && !detail.pending.has(song));
    const outcomes = await Promise.all(missing.map(async detail => {
      const pending = { edited: false };
      const canApply = () => isKept() && song.title === name && !detail.valid(song[detail.field]) && !pending.edited;
      detail.pending.set(song, pending);
      if (song === activeSong()) detail.status.textContent = "Looking up…";
      updateDetailControls();
      try {
        const value = await fetchDetail(detail, lookupTitle);
        if (!canApply()) return { applied: false };
        if (value === null) return { missed: detail.name };
        song[detail.field] = value;
        if (song === activeSong()) detail.fill(value);
        return { applied: true };
      } catch (error) {
        console.warn(`Couldn’t look up ${detail.name}:`, error);
        return canApply() ? { missed: detail.name } : { applied: false };
      } finally {
        detail.pending.delete(song);
        if (song === activeSong() && !pending.edited) detail.status.textContent = "";
        updateDetailControls();
      }
    }));
    if (!isKept()) return;
    if (outcomes.some(outcome => outcome.applied) && persist() && songs.includes(song)) {
      renderLibrary();
      if (viewMode === "set") renderSetlist();
    }
    const missed = outcomes.map(outcome => outcome.missed).filter(Boolean);
    if (missed.length) {
      const list = missed.length > 1 ? `${missed.slice(0, -1).join(", ")} or ${missed.at(-1)}` : missed[0];
      notify(`Couldn’t find the song’s ${list}. You can add ${missed.length > 1 ? "them" : "it"} by hand.`);
    }
  }

  function setMetadataProgress(text = "") {
    $("metadata-progress-text").textContent = text;
    $("metadata-progress").hidden = !text;
  }

  async function fillMissingDetails(targetSongs) {
    if (!lookupAvailable || metadataBatch) return;
    const uniqueSongs = [...new Map(targetSongs.map(song => [song.id, song])).values()]
      .filter(song => songs.includes(song) && Object.values(details).some(detail => !detail.valid(song[detail.field])));
    if (!uniqueSongs.length) {
      notify("All songs in this selection already have details.");
      return;
    }

    const controller = new AbortController();
    metadataBatch = controller;
    $("fill-library-details").disabled = true;
    $("fill-setlist-details").disabled = true;
    let filled = 0, processed = 0, saveFailed = false;
    try {
      for (const [index, song] of uniqueSongs.entries()) {
        if (controller.signal.aborted) break;
        const name = song.title;
        setMetadataProgress(`Looking up details · ${index + 1} of ${uniqueSongs.length}: ${name || "Untitled song"}`);
        const missing = Object.values(details).filter(detail =>
          !detail.valid(song[detail.field]) &&
          !detail.pending.has(song) &&
          !(song.id === currentId && detail.manual));
        const outcomes = await Promise.all(missing.map(async detail => {
          const pending = { edited: false };
          detail.pending.set(song, pending);
          try {
            const value = await fetchDetail(detail, name, controller.signal);
            if (value === null || controller.signal.aborted || !songs.includes(song) ||
              song.title !== name || detail.valid(song[detail.field]) || pending.edited) return false;
            song[detail.field] = value;
            if (song.id === currentId) detail.fill(value);
            return true;
          } catch (error) {
            if (!controller.signal.aborted && error.name !== "AbortError") {
              console.warn(`Couldn’t look up ${detail.name}:`, error);
            }
            return false;
          } finally {
            if (detail.pending.get(song) === pending) detail.pending.delete(song);
            if (song.id === currentId && !pending.edited) detail.status.textContent = "";
            updateDetailControls();
          }
        }));
        const songFilled = outcomes.filter(Boolean).length;
        filled += songFilled;
        processed++;
        if (songFilled) {
          if (!persist()) {
            saveFailed = true;
            break;
          }
          renderLibrary();
          if (viewMode === "set") renderSetlist();
        }
      }
    } finally {
      const cancelled = controller.signal.aborted;
      metadataBatch = null;
      setMetadataProgress();
      $("fill-library-details").disabled = false;
      $("fill-setlist-details").disabled = false;
      const remaining = uniqueSongs.reduce((count, song) =>
        count + Object.values(details).filter(detail => !detail.valid(song[detail.field])).length, 0);
      if (!saveFailed) {
        notify(`Found ${plural(filled, "detail")} across ${plural(processed, "song")}.${remaining ? ` ${plural(remaining, "detail")} still missing.` : " All details are filled."}${cancelled ? " Cancelled." : ""}`);
      }
    }
  }

  $("download-form").addEventListener("submit", async event => {
    event.preventDefault();
    const query = $("download-query").value.trim();
    if (viewMode !== "add" || !query || download) return;
    const request = ++fileRequest;
    const started = Date.now();
    download = { abort: new AbortController(), timer: 0 };
    const panel = $("download-progress");
    panel.hidden = false;
    panel.classList.add("is-running");
    panel.classList.remove("is-error");
    $("progress-title").textContent = `Downloading "${query}"`;
    $("progress-note").textContent = "";
    $("progress-retry").hidden = true;
    $("progress-cancel").textContent = "Cancel";
    $("progress-time").textContent = "0:00";
    download.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      $("progress-time").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }, 1000);
    ["Searching Ultimate Guitar", "Choosing the best version", "Getting the song", "Preparing chords and lyrics"]
      .forEach((text, i) => { document.querySelectorAll(".progress-steps li")[i].textContent = text; });
    progressStep("search");
    setDownloading(true);
    try {
      const response = await fetch("api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, type: document.querySelector('input[name="download-type"]:checked')?.value || "" }),
        signal: download.abort.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || `Download failed (${response.status}).`);
      }
      let result = null;
      await readEvents(response, item => {
        if (item.type === "progress") handleProgress(item, query);
        else if (item.type === "error") throw new Error(item.error);
        else if (item.type === "done") result = item;
      });
      if (!result) throw new Error("The server stopped before the download finished.");
      progressStep("read", "Preparing chords and lyrics");
      const song = typeof result.text === "string"
        ? { title: result.title, content: result.text.replace(/\n+$/, "") }
        : await readPdf(new File([Uint8Array.from(atob(result.pdf), char => char.charCodeAt(0))], `${result.title}.pdf`, { type: "application/pdf" }));
      if (request !== fileRequest) return;
      if (!openDraft(song)) { progressFinish("done", "Download not loaded", "The current unsaved text was kept."); return; }
      downloadedDraft = { id: newId(), title: song.title };
      progressFinish("done", `Ready to review: ${song.title}`, "Choose Save to library if you want to keep this song.");
      void fillDownloadedDetails(downloadedDraft, result.title);
      setTimeout(() => { if (!download && request === fileRequest) $("download-progress").hidden = true; }, 4000);
    } catch (error) {
      if (request !== fileRequest) return;
      if (error.name === "AbortError") { $("download-progress").hidden = true; notify("Download cancelled."); return; }
      progressFinish("error", "Download failed",
        error instanceof TypeError ? "Could not reach the download server. Is it still running?" : error.message);
    } finally {
      clearInterval(download.timer);
      download = null;
      setDownloading(false);
    }
  });
  $("progress-cancel").addEventListener("click", () => {
    if (download) { cancelAcquisition(); notify("Download cancelled."); }
    else $("download-progress").hidden = true;
  });
  const NOTICE_KEY = "songbook-screen/web-notice-dismissed";
  function updateWorkspace() {
    const adding = viewMode === "add", editing = viewMode === "edit";
    $("workspace-heading").textContent = editing ? "Edit song" : "Add a song";
    $("workspace-intro").textContent = editing ? "Update the song text or details."
      : `${webOnly ? "Import or paste" : "Download, import, or paste"} a song. Save it to keep it in your library.`;
    $("download-form").hidden = !adding || !lookupAvailable;
    $("web-notice").hidden = !adding || !webOnly || webNoticeDismissed;
    $("import-song-control").hidden = $("import-hint").hidden = $("new-song").hidden = !adding;
    $("save-song").textContent = editing ? "Save changes" : "Save to library";
  }
  $("web-notice-dismiss").addEventListener("click", () => {
    webNoticeDismissed = true;
    updateWorkspace();
    try { localStorage.setItem(NOTICE_KEY, "1"); } catch {}
  });
  $("web-notice-paste").addEventListener("click", () => {
    const content = $("song-content");
    content.focus();
    content.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  // Downloads need the local Node server; static hosts such as GitHub Pages have none.
  (document.documentElement.dataset.hosting === "static"
    ? Promise.resolve(null)
    : fetch("api/status", { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null)
  ).then(data => {
    if (!data) {
      webOnly = true;
      try { webNoticeDismissed = localStorage.getItem(NOTICE_KEY) === "1"; } catch {}
      $("bpm-offline-note").hidden = false;
      $("song-details-web-note").hidden = false;
      updateWorkspace();
      return;
    }
    lookupAvailable = true;
    updateWorkspace();
    $("bpm-lookup").hidden = false;
    $("fill-library-details").hidden = homeTab !== "songs";
    $("fill-setlist-details").hidden = viewMode !== "set";
    for (const detail of Object.values(details)) detail.find.hidden = false;
    updateDetailControls();
    if (!data.ugpdf) {
      $("download-button").disabled = true;
      $("download-status").classList.add("download-warning");
      $("download-status").textContent = "Download is unavailable: the server can't find ugpdf. Install ugpdf (github.com/ltpitt/ultimateguitar-tab-to-pdf) and restart the server, or set UGPDF to its path.";
    }
  }).catch(() => {});

  // Metronome: Web Audio clicks scheduled slightly ahead of time by a short
  // timer, so the beat stays steady even when the page is busy.
  let audio = null, metro = null, countingIn = false, pulseFrame = 0, taps = [];
  const effectiveBpm = () => bpm ?? 100;

  function saveTempo() {
    const song = activeSong();
    if (song && viewMode === "reader") {
      if (bpm) song.bpm = bpm; else delete song.bpm;
      if (meter !== "4/4") song.meter = meter; else delete song.meter;
    }
    const pending = details.bpm.pending.get(song);
    if (pending) pending.edited = true;
    persist();
  }

  function setBpm(value) {
    if (!Number.isFinite(value)) return;
    bpm = Math.min(300, Math.max(30, Math.round(value)));
    saveTempo();
    updateTempoControls();
  }

  function updateTempoControls(resetLookup = false) {
    const shown = effectiveBpm();
    $("metro-bpm").textContent = shown;
    $("metro-button").setAttribute("aria-label", `Metronome, ${shown} BPM${metro ? ", playing" : ""}`);
    $("metro-button").classList.toggle("is-unset", !bpm);
    if (document.activeElement !== $("bpm-input")) $("bpm-input").value = shown;
    if (document.activeElement !== bpmField) bpmField.value = bpm ?? "";
    updateDetailControls();
    document.querySelectorAll('input[name="meter"]').forEach(input => { input.checked = input.value === meter; });
    $("count-in").checked = countIn;
    $("link-metronome").checked = linkMetronome;
    const running = Boolean(metro) && !metro.startedForCountIn;
    $("metro-start").textContent = running ? "■ Stop metronome" : "▶ Start metronome";
    $("metro-button").classList.toggle("is-running", Boolean(metro));
    const beats = $("metro-beats");
    if (beats.childElementCount !== METERS[meter].clicks) {
      beats.replaceChildren(...Array.from({ length: METERS[meter].clicks }, (_, i) =>
        Object.assign(document.createElement("span"), { className: clickAccent(meter, i) ? "accent" : "" })));
    }
    if (resetLookup) { $("bpm-results").replaceChildren(); $("bpm-status").textContent = ""; }
  }

  function playClick(time, accent) {
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.frequency.value = [1000, 1400, 1900][accent];
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime([0.35, 0.5, 0.8][accent], time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    osc.connect(gain).connect(audio.destination);
    osc.start(time);
    osc.stop(time + 0.06);
  }

  function schedule() {
    while (metro && metro.next < audio.currentTime + 0.12) {
      if (metro.click === 0 && metro.countIn !== null) {
        if (metro.countIn === 0) {
          // The count-in bar is done: scrolling starts on this downbeat.
          const at = metro.next;
          metro.countIn = null;
          metro.scrollTimer = setTimeout(() => {
            countingIn = false;
            metro.startedForCountIn = false;
            startScroll();
            updateTempoControls();
          }, Math.max(0, (at - audio.currentTime) * 1000));
        } else metro.countIn--;
      }
      playClick(metro.next, clickAccent(meter, metro.click));
      metro.pulses.push({ time: metro.next, click: metro.click, counting: metro.countIn !== null });
      metro.next += clickInterval(effectiveBpm(), meter);
      metro.click = (metro.click + 1) % METERS[meter].clicks;
    }
  }

  // Lights the beat dots, the transport dot and the count-in number in time with the sound.
  function showPulse() {
    if (!metro) return;
    const now = audio.currentTime;
    while (metro.pulses.length > 1 && metro.pulses[1].time <= now) metro.pulses.shift();
    const pulse = metro.pulses[0];
    if (pulse && pulse.time <= now && pulse !== metro.shown) {
      metro.shown = pulse;
      [...$("metro-beats").children].forEach((dot, i) => dot.classList.toggle("on", i === pulse.click));
      const button = $("metro-button");
      button.classList.remove("beat", "downbeat");
      void button.offsetWidth;
      button.classList.add(pulse.click === 0 ? "downbeat" : "beat");
      if (countingIn && pulse.counting) showCountIn(pulse.click);
    }
    pulseFrame = requestAnimationFrame(showPulse);
  }

  // The app's one sound output, or null where the browser has none. Browsers only allow
  // sound after a user gesture, which is where this is called from.
  function openAudio() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) { notify("Sound is not available in this browser.", true); return null; }
    audio ||= new AudioContextClass();
    audio.resume?.().catch(() => {});
    return audio;
  }

  function startMetronome({ startedForCountIn = false } = {}) {
    if (!openAudio()) return false;
    metro = { next: audio.currentTime + 0.06, click: 0, countIn: startedForCountIn ? 1 : null, startedForCountIn, pulses: [], shown: null, scrollTimer: 0, timer: 0 };
    metro.timer = setInterval(schedule, 25);
    schedule();
    cancelAnimationFrame(pulseFrame);
    pulseFrame = requestAnimationFrame(showPulse);
    wakeControls();
    updateTempoControls();
    return true;
  }

  function stopMetronome() {
    if (countingIn) cancelCountIn();
    if (!metro) return;
    clearInterval(metro.timer);
    clearTimeout(metro.scrollTimer);
    metro = null;
    cancelAnimationFrame(pulseFrame);
    $("metro-button").classList.remove("beat", "downbeat");
    [...$("metro-beats").children].forEach(dot => dot.classList.remove("on"));
    updateTempoControls();
    wakeControls();
  }

  function toggleMetronome() {
    if (!metro) startMetronome();
    else if (metro.startedForCountIn) {
      metro.startedForCountIn = false;
      updateTempoControls();
    } else stopMetronome();
  }

  // One bar of clicks, then scrolling starts on the next downbeat. With the
  // metronome already running, the count-in rides on its beat and it keeps going.
  function beginCountIn() {
    // A bar already under way finishes first, then one full bar is counted.
    if (metro) metro.countIn = 1;
    else if (!startMetronome({ startedForCountIn: true })) { startScroll(); return; }
    countingIn = true;
    showCountIn();
  }

  function cancelCountIn() {
    countingIn = false;
    if (metro) {
      clearTimeout(metro.scrollTimer);
      metro.countIn = null;
      if (metro.startedForCountIn) stopMetronome();
    }
    pause();
  }

  function showCountIn(click) {
    const toggle = $("scroll-toggle");
    toggle.innerHTML = `<span aria-hidden="true">${click === undefined ? "…" : click + 1}</span><span class="label">Counting in</span>`;
    toggle.setAttribute("aria-label", "Cancel count-in");
  }

  function placeMetronome() {
    const rect = $("metro-button").getBoundingClientRect();
    const panel = $("metro-panel");
    panel.style.setProperty("--metro-bottom", `${Math.max(8, innerHeight - rect.top + 8)}px`);
    panel.style.setProperty("--metro-right", `${Math.max(8, innerWidth - rect.right)}px`);
  }

  function openMetronome() {
    placeMetronome();
    $("metro-panel").hidden = false;
    $("metro-button").setAttribute("aria-expanded", "true");
    wakeControls();
    requestAnimationFrame(() => $("metro-start").focus({ preventScroll: true }));
  }

  function closeMetronome() {
    $("metro-panel").hidden = true;
    $("metro-button").setAttribute("aria-expanded", "false");
    wakeControls();
  }

  $("metro-button").addEventListener("click", () => {
    if ($("metro-panel").hidden) openMetronome(); else closeMetronome();
  });
  document.addEventListener("pointerdown", event => {
    if (!$("metro-panel").hidden && !event.target.closest("#metro-panel, #metro-button")) closeMetronome();
  });
  window.addEventListener("resize", () => { if (!$("metro-panel").hidden) placeMetronome(); });
  $("metro-start").addEventListener("click", toggleMetronome);
  stepperHold($("bpm-down"), () => setBpm(effectiveBpm() - 1));
  stepperHold($("bpm-up"), () => setBpm(effectiveBpm() + 1));
  $("bpm-input").addEventListener("change", () => {
    if ($("bpm-input").value !== "") setBpm(Number($("bpm-input").value));
    $("bpm-input").value = effectiveBpm();
  });
  $("bpm-input").addEventListener("keydown", event => { if (event.key === "Enter") $("bpm-input").blur(); });
  function tap() {
    taps = [...taps, performance.now()].slice(-12);
    const tapped = tapTempo(taps);
    if (tapped) setBpm(tapped);
    $("metro-tap").classList.remove("tapped");
    void $("metro-tap").offsetWidth;
    $("metro-tap").classList.add("tapped");
  }
  // Taps register on press, not release, so they land on the beat.
  $("metro-tap").addEventListener("pointerdown", event => { event.preventDefault(); tap(); });
  $("metro-tap").addEventListener("click", event => { if (event.detail === 0) tap(); });
  document.querySelectorAll('input[name="meter"]').forEach(input => input.addEventListener("change", () => {
    meter = input.value;
    if (metro) metro.click = 0;
    saveTempo();
    updateTempoControls();
  }));
  $("count-in").addEventListener("change", () => { countIn = $("count-in").checked; persist(); });
  $("link-metronome").addEventListener("change", () => { linkMetronome = $("link-metronome").checked; persist(); });
  $("bpm-find").addEventListener("click", async () => {
    const status = $("bpm-status"), list = $("bpm-results");
    if (!title.value.trim()) { status.textContent = "Give the song a title first."; return; }
    $("bpm-find").disabled = true;
    status.textContent = "Searching…";
    list.replaceChildren();
    try {
      const response = await fetch(`api/bpm?q=${encodeURIComponent(title.value)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The search failed.");
      if (!data.results.length) { status.textContent = "Nothing found. Tap along or type the BPM instead."; return; }
      status.textContent = "Pick the closest match. Online tempos are sometimes doubled or halved: use ½ or ×2.";
      for (const result of data.results) {
        const name = [result.title, result.artist].filter(Boolean).join(" · ");
        const { item } = listRow(name, () => setBpm(result.bpm), [
          { text: "½", label: `Use ${Math.round(result.bpm / 2)} BPM`, onClick: () => setBpm(result.bpm / 2), disabled: result.bpm / 2 < 30, className: "bpm-scale" },
          { text: "×2", label: `Use ${result.bpm * 2} BPM`, onClick: () => setBpm(result.bpm * 2), disabled: result.bpm * 2 > 300, className: "bpm-scale" },
        ], `${result.bpm} BPM`);
        item.title = `From ${result.source}`;
        list.append(item);
      }
    } catch (error) {
      status.textContent = error instanceof TypeError ? "Could not reach the server." : error.message;
    } finally {
      $("bpm-find").disabled = false;
    }
  });

  // Browsers cap this storage at a few million characters, and the cap differs between
  // them. It is measured once per device by filling the free space with a throwaway entry.
  const CAPACITY_KEY = "songbook-screen/capacity", PROBE_KEY = "songbook-screen/probe";
  function measureCapacity() {
    const measure = () => {
      try {
        // Another tab may have measured while this one waited its turn.
        capacity = Number(localStorage.getItem(CAPACITY_KEY)) || 0;
        if (!capacity) {
          let fits = 0, tooBig = 16 * 1024 * 1024;
          try {
            while (tooBig - fits > 32 * 1024) {
              const size = (fits + tooBig) >> 1;
              try { localStorage.setItem(PROBE_KEY, "x".repeat(size)); fits = size; } catch { tooBig = size; }
            }
          } finally {
            localStorage.removeItem(PROBE_KEY);
          }
          capacity = fits + savedText.length;
          localStorage.setItem(CAPACITY_KEY, String(capacity));
        }
      } catch {
        capacity = 0;
      }
      updateSettingsStatus();
    };
    // One tab at a time: another tab's throwaway entry would make the space look smaller.
    if (navigator.locks) navigator.locks.request(CAPACITY_KEY, measure).catch(() => {});
    else measure();
  }

  // The dot on the settings button means something in Settings needs attention.
  function updateSettingsStatus() {
    const days = backedUp ? Math.floor((Date.now() - backedUp) / 86_400_000) : null;
    $("backup-status").textContent = backedUp
      ? `Last backed up ${days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}`
      : "Last backed up: never";
    const use = capacity ? savedText.length / capacity : 0, nearlyFull = use >= 0.8;
    const share = use < 0.01 ? "less than 1%" : `${Math.min(100, Math.round(use * 100))}%`;
    const storage = $("storage-status");
    storage.hidden = !capacity;
    storage.classList.toggle("warning", nearlyFull);
    storage.textContent = `Your library fills ${share} of the space this browser allows.${nearlyFull
      ? " Once it is full, changes can no longer be saved. Download a backup, then remove songs you no longer need." : ""}`;
    $("backup-dot").hidden = !(nearlyFull || (songs.length && (!backedUp || days > 30)));
  }

  $("settings-button").addEventListener("click", () => { location.hash = "#/settings"; });
  $("backup-button").addEventListener("click", () => {
    const backup = buildBackup(songs, { minFont: defaultMinFont }, setlists);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
    link.download = `songbook-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    backedUp = Date.now();
    if (!persist()) return;
    updateSettingsStatus();
    notify(`Backup of ${plural(songs.length, "song")}${setlists.length ? ` and ${plural(setlists.length, "setlist")}` : ""} downloaded. Keep the file somewhere safe.`);
  });
  let restoreRequest = null;
  const restoreUrl = $("restore-url");
  const restoreStatus = $("restore-status");

  function setRestoreStatus(text, error = false) {
    restoreStatus.textContent = text;
    restoreStatus.classList.toggle("error", error);
  }

  function setRestoreBusy(busy) {
    $("restore-button").disabled = $("restore-url-button").disabled = restoreUrl.disabled = busy;
  }

  function resetRestore() {
    restoreRequest?.abort();
    restoreRequest = null;
    if ($("restore-conflict").open) $("restore-conflict").close();
    setRestoreBusy(false);
    setRestoreStatus("");
    restoreUrl.value = "";
  }

  // Asks what to do with each song whose text differs from the backup's.
  // Resolves to the choices for mergeBackup, or null when the dialog is dismissed.
  async function askConflicts(conflicts) {
    const dialog = $("restore-conflict"), all = $("restore-conflict-all"), choices = {};
    // Without <dialog> support both versions are kept, as before.
    if (!dialog.showModal) return choices;
    let forAll = "";
    for (const [position, conflict] of conflicts.entries()) {
      if (!forAll) {
        const count = conflicts.length > 1 ? ` Song ${position + 1} of ${conflicts.length}.` : "";
        $("restore-conflict-text").textContent = `“${conflict.title || "Untitled song"}” is already in your library with different text.${count}`;
        all.checked = false;
        all.closest("label").hidden = position === conflicts.length - 1;
        dialog.returnValue = "";
        dialog.showModal();
        await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
        if (!dialog.returnValue) return null;
        if (all.checked) forAll = dialog.returnValue;
      }
      choices[conflict.index] = forAll || dialog.returnValue;
    }
    return choices;
  }

  async function restoreBackup(load, timeout = 0) {
    if (viewMode !== "settings" || restoreRequest) return false;
    const request = restoreRequest = new AbortController();
    const timer = timeout ? setTimeout(() => request.abort(), timeout) : undefined;
    setRestoreBusy(true);
    setRestoreStatus("Reading backup…");
    try {
      const backup = await load(request.signal);
      // The backup has arrived; answering the questions below is not on the clock.
      clearTimeout(timer);
      if (restoreRequest !== request) return false;
      const choices = await askConflicts(backupConflicts({ songs, setlists }, backup));
      if (restoreRequest !== request) return false;
      if (!choices) {
        setRestoreStatus("Restore cancelled. Your library is unchanged.");
        return false;
      }
      const unedited = !isDirty();
      const merged = mergeBackup({ songs, setlists }, backup, newId, choices);
      const defaultFont = backup.settings.minFont || defaultMinFont;
      if (!persist({ library: merged.songs, savedSetlists: merged.setlists, defaultFont })) {
        setRestoreStatus("The browser couldn't save the restore. Your library is unchanged.", true);
        return false;
      }
      songs = merged.songs; setlists = merged.setlists;
      defaultMinFont = defaultFont;
      // The open song may have gained details; show them unless it has unsaved edits.
      const open = songs.find(entry => entry.id === currentId);
      if (open && unedited) showSong(open);
      else if (!isMinFont(open?.minFont)) minFont.value = defaultMinFont;
      renderLibrary(); scheduleRender();
      const known = merged.skippedSongs ? ` ${merged.skippedSongs} already in your library${merged.filledSongs ? `, ${merged.filledSongs} with missing details filled in` : ""}.` : "";
      const replaced = merged.replacedSongs ? ` ${merged.replacedSongs} replaced with the backup’s version.` : "";
      setRestoreStatus(`Restored ${plural(merged.addedSongs, "song")} and ${plural(merged.addedSets, "setlist")}.${known}${replaced}`);
      return true;
    } catch (error) {
      if (restoreRequest === request) {
        setRestoreStatus(request.signal.aborted ? "The URL took too long to respond. Try again or restore from a file." : error.message || "Could not restore this backup.", true);
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (restoreRequest === request) {
        restoreRequest = null;
        setRestoreBusy(false);
      }
    }
  }

  $("restore-button").addEventListener("click", () => $("restore-input").click());
  $("restore-input").addEventListener("change", event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) void restoreBackup(async () => parseBackup(await file.text()));
  });
  $("restore-url-form").addEventListener("submit", async event => {
    event.preventDefault();
    const url = restoreUrl.value;
    if (await restoreBackup(signal => loadBackupUrl(url, { signal }), 15_000)) restoreUrl.value = "";
  });
  $("add-song").addEventListener("click", () => {
    focusOnArrival = () => ($("download-form").hidden ? title : $("download-query")).focus();
    location.hash = "#/add";
  });
  $("back-library").addEventListener("click", () => { location.hash = backTarget(); });
  $("new-setlist").addEventListener("click", () => {
    const set = { id: newId(), name: "", songIds: [] };
    setlists.unshift(set);
    persist();
    focusOnArrival = () => $("setlist-name").focus();
    location.hash = setRoute(set.id);
  });
  $("setlist-name").addEventListener("input", () => {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    if (!set) return;
    set.name = $("setlist-name").value;
    persist();
    document.title = `${set.name || "Untitled setlist"} – Songbook Screen`;
  });
  $("setlist-add").addEventListener("click", () => setSetlistPickerOpen($("setlist-add-panel").hidden));
  $("setlist-search").addEventListener("input", renderSetlistPicker);
  $("setlist-play").addEventListener("click", () => {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    const song = songs.find(entry => entry.id === set?.songIds[0]);
    if (!song || !loadSong(song)) return;
    location.hash = setRoute(set.id, 1);
    // Browsers without full screen, such as iPhone Safari, just open the reader.
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => notify("Full screen is not available here.", true));
    }
  });
  $("setlist-delete").addEventListener("click", () => {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    if (set && deleteSetlist(set)) location.hash = "#/sets";
  });
  $("fill-library-details").addEventListener("click", () => void fillMissingDetails(songs));
  $("fill-setlist-details").addEventListener("click", () => {
    const set = setlists.find(entry => entry.id === currentSet?.id);
    if (set) void fillMissingDetails(set.songIds.map(id => songs.find(song => song.id === id)).filter(Boolean));
  });
  $("metadata-cancel").addEventListener("click", () => metadataBatch?.abort());
  $("setlist-prev").addEventListener("click", () => stepSetlist(-1));
  $("setlist-next").addEventListener("click", () => stepSetlist(1));
  $("edit-current").addEventListener("click", () => { location.hash = editRoute(currentId, currentSet); });
  $("fullscreen-toggle").addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => notify("Full screen is not available here.", true));
  });
  // Focus mode: in full screen only the song and its controls are visible,
  // and the controls fade away after a few idle seconds.
  let idleTimer = 0;
  function wakeControls() {
    document.body.classList.remove("controls-idle");
    clearTimeout(idleTimer);
    if (document.fullscreenElement && !metro && $("metro-panel").hidden) idleTimer = setTimeout(() => document.body.classList.add("controls-idle"), 3000);
  }
  ["pointermove", "pointerdown", "keydown"].forEach(type => document.addEventListener(type, wakeControls, { passive: true }));
  $("fullscreen-exit").addEventListener("click", () => document.exitFullscreen().catch(() => {}));
  // Topbar recedes while reading down the song and returns on scroll-up.
  let scrollAnchor = 0;
  view.addEventListener("scroll", () => {
    if (viewMode !== "reader") return;
    updatePageButtons();
    const top = view.scrollTop;
    const nearEnd = top > view.scrollHeight - view.clientHeight - 80;
    const hidden = document.body.classList.contains("topbar-hidden");
    if (!hidden) {
      if (top > scrollAnchor + 24 && top > 60) { document.body.classList.add("topbar-hidden"); scrollAnchor = top; }
      else if (top < scrollAnchor) scrollAnchor = top;
    } else if ((top < scrollAnchor - 24 && !nearEnd) || top <= 60) {
      document.body.classList.remove("topbar-hidden");
      scrollAnchor = top;
    } else if (top > scrollAnchor) {
      scrollAnchor = top;
    }
  }, { passive: true });
  let fullscreenExitTime = 0;
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) fullscreenExitTime = Date.now();
    document.body.classList.toggle("is-fullscreen", Boolean(document.fullscreenElement));
    wakeControls();
    const label = document.fullscreenElement ? "Exit full screen" : "Full screen";
    $("fullscreen-toggle").innerHTML = `<span aria-hidden="true">⛶</span><span class="label">${label}</span>`;
    $("fullscreen-toggle").setAttribute("aria-label", label);
    scheduleRender();
  });
  $("library-search").addEventListener("input", renderLibrary);
  $("scroll-toggle").addEventListener("click", toggleScroll);
  $("scroll-reset").addEventListener("click", resetScroll);
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    // An open dialog handles its own keys, Escape included; the view behind it stays put.
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      if (!$("metro-panel").hidden) { event.preventDefault(); closeMetronome(); $("metro-button").focus(); return; }
      // One Escape leaves full screen (even where the browser doesn't do it
      // natively); the next one leaves the reader.
      if (document.fullscreenElement) { event.preventDefault(); document.exitFullscreen().catch(() => {}); }
      else if (viewMode !== "home" && Date.now() - fullscreenExitTime > 500) { event.preventDefault(); location.hash = backTarget(); }
      return;
    }
    if (event.target.closest("input, textarea, select, [contenteditable='true']")) return;
    // Page-turner pedals send arrows or Page Up/Down; they must work even
    // after a button (like Next) kept focus.
    // Page Down and Page Up turn the page, then the song; ← → change songs at once.
    if (viewMode === "reader" && (event.key === "PageDown" || event.key === "PageUp")) {
      event.preventDefault();
      turnPage(event.key === "PageDown" ? 1 : -1);
      return;
    }
    if (viewMode === "reader" && currentSet) {
      if (event.key === "ArrowRight") { event.preventDefault(); stepSetlist(1); return; }
      if (event.key === "ArrowLeft") { event.preventDefault(); stepSetlist(-1); return; }
    }
    if (event.key.toLowerCase() === "m" && viewMode === "reader") { event.preventDefault(); toggleMetronome(); return; }
    if (event.target.closest("button")) return;
    if (event.code === "Space") { event.preventDefault(); toggleScroll(); }
    else if (event.key.toLowerCase() === "r") { event.preventDefault(); resetScroll(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { pause(); stopMetronome(); stopTuner(); } else { syncLibrary(); lookForUpdate(); syncSoon(); }
    updateWakeLock();
  });
  window.addEventListener("resize", scheduleRender);
  // Page buttons, a Settings choice kept on this device.
  const PAGE_BUTTONS_KEY = "songbook-screen/page-buttons";
  function showPageButtons(shown) {
    $("page-buttons").hidden = !shown;
    $("page-buttons-setting").checked = shown;
    scheduleRender();
  }
  try { showPageButtons(localStorage.getItem(PAGE_BUTTONS_KEY) === "1"); } catch {}
  $("page-buttons-setting").addEventListener("change", () => {
    const shown = $("page-buttons-setting").checked;
    try {
      if (shown) localStorage.setItem(PAGE_BUTTONS_KEY, "1"); else localStorage.removeItem(PAGE_BUTTONS_KEY);
    } catch {}
    showPageButtons(shown);
  });
  // Once the controls have faded in full screen, the first press only brings them back.
  let pressWoke = false;
  $("page-buttons").addEventListener("pointerdown", () => { pressWoke = document.body.classList.contains("controls-idle"); });
  // The song keeps the focus, so Space still starts and pauses scrolling.
  $("page-buttons").addEventListener("mousedown", event => event.preventDefault());
  for (const [button, direction] of [[$("page-back"), -1], [$("page-forward"), 1]]) {
    button.addEventListener("click", event => {
      // A key press (detail 0) always turns the page.
      const woke = pressWoke && event.detail > 0;
      pressWoke = false;
      if (!woke) turnPage(direction);
    });
  }

  // Chord diagrams. The fingerings are fetched the first time one is asked for. The
  // fingering chosen for a chord is remembered on this device, by the chord's name.
  const SHAPES_KEY = "songbook-screen/chord-shapes", LEFT_HANDED_KEY = "songbook-screen/left-handed";
  let chordDb = null, leftHanded = false;
  try { leftHanded = localStorage.getItem(LEFT_HANDED_KEY) === "1"; } catch {}
  $("left-handed").checked = leftHanded;
  // Left-handed also moves the page buttons to the left, the strumming-hand side.
  document.body.classList.toggle("left-handed", leftHanded);
  $("left-handed").addEventListener("change", () => {
    leftHanded = $("left-handed").checked;
    document.body.classList.toggle("left-handed", leftHanded);
    try {
      if (leftHanded) localStorage.setItem(LEFT_HANDED_KEY, "1"); else localStorage.removeItem(LEFT_HANDED_KEY);
    } catch {}
  });
  function savedShapes() {
    try {
      const shapes = JSON.parse(localStorage.getItem(SHAPES_KEY));
      return shapes && typeof shapes === "object" && !Array.isArray(shapes) ? shapes : {};
    } catch { return {}; }
  }
  function loadChords() {
    chordDb ??= fetch(CHORDS_URL).then(response => {
      if (!response.ok) throw new Error(`Chord diagrams: ${response.status}`);
      return response.json();
    }).catch(error => { chordDb = null; throw error; });
    return chordDb;
  }
  function chordCard(db, name, heading) {
    const card = document.createElement("li"), found = fingerings(db, name);
    const add = (parent, tag, className = "", text = "") => {
      const element = document.createElement(tag);
      element.className = className; element.textContent = text;
      parent.append(element);
      return element;
    };
    card.className = "chord-card";
    if (heading) add(card, "h3", "", name);
    if (!found?.positions.length) {
      add(card, "p", "muted small", "The chord library has no fingering for this chord.");
      return card;
    }
    const { positions } = found;
    const figure = add(card, "div", "chord-diagram"), frets = add(card, "p", "chord-frets");
    figure.setAttribute("role", "img");
    let shape = Number(savedShapes()[name]);
    if (!Number.isInteger(shape) || shape < 0 || shape >= positions.length) shape = 0;
    const stepper = add(card, "div", "duration-stepper chord-shapes");
    stepper.setAttribute("role", "group");
    stepper.setAttribute("aria-label", `Fingerings for ${name}`);
    const previous = add(stepper, "button", "button secondary", "‹"), count = add(stepper, "output"), next = add(stepper, "button", "button secondary", "›");
    const show = () => {
      figure.innerHTML = chordDiagram(positions[shape], leftHanded);
      figure.setAttribute("aria-label", `${name}, fingering ${shape + 1} of ${positions.length}`);
      frets.textContent = fretText(positions[shape]);
      count.textContent = `${shape + 1} / ${positions.length}`;
    };
    [[previous, -1, "Previous fingering"], [next, 1, "Next fingering"]].forEach(([button, step, label]) => {
      button.type = "button";
      button.setAttribute("aria-label", `${label} for ${name}`);
      button.disabled = positions.length < 2;
      button.addEventListener("click", () => {
        shape = (shape + step + positions.length) % positions.length;
        // Read again before saving, so a choice made in another tab is kept.
        const shapes = savedShapes();
        if (shape) shapes[name] = shape; else delete shapes[name];
        try { localStorage.setItem(SHAPES_KEY, JSON.stringify(shapes)); } catch {}
        show();
      });
    });
    show();
    if (found.withoutBass) add(card, "p", "muted small", `Shown without the ${found.withoutBass} in the bass.`);
    return card;
  }
  // Shows how to play one chord, or every chord in the song.
  async function showChords(only = null) {
    const dialog = $("chord-dialog"), list = $("chord-list"), status = $("chord-status");
    if (playing || countingIn) pauseScroll();
    $("chord-dialog-title").textContent = only ?? "Chords in this song";
    $("chord-all").hidden = !only || songChords.length < 2;
    list.replaceChildren();
    dialog.classList.toggle("single", Boolean(only));
    status.textContent = "Loading chord diagrams…";
    if (!dialog.open) dialog.showModal();
    try {
      const db = await loadChords();
      list.replaceChildren(...(only ? [only] : songChords).map(name => chordCard(db, name, !only)));
      status.textContent = "";
    } catch {
      status.textContent = "Chord diagrams could not be loaded. Check your connection and try again.";
    }
  }
  display.addEventListener("click", event => {
    const chord = event.target.closest(".chord");
    if (chord) void showChords(chord.textContent);
  });
  $("chords-button").addEventListener("click", () => void showChords());
  $("chord-all").addEventListener("click", () => void showChords());
  // Pressing a chord focuses the song, as pressing its words does. Focus returns there
  // when the diagram closes, so Space starts and pauses scrolling again.
  display.addEventListener("mousedown", event => {
    if (!event.target.closest(".chord")) return;
    event.preventDefault();
    view.focus({ preventScroll: true });
  });

  // The tuner plays the note of each string, and listens to the guitar through the
  // microphone to show which note it hears and how far from it the string is.
  const tuner = { strings: [], tone: null, playing: -1, stream: null, analyser: null, frame: 0, heard: [], heardAt: 0, listening: false };
  // Shows a note: one that is playing, or one that is heard, with `off` saying which
  // string it is nearest to and how far from it.
  function showTunerNote(hertz, off = null) {
    const note = noteAt(hertz), named = tuner.strings.find(string => string.midi === note.midi);
    const near = off && Math.abs(off.cents) <= 50, name = off && tuner.strings[off.string].name;
    $("tuner-note").textContent = `${named?.name ?? note.name}${note.octave}`;
    $("tuner-hertz").textContent = `${hertz.toFixed(off ? 1 : 2)} Hz`;
    $("tuner-needle").hidden = !off;
    $("tuner-needle").style.left = `${50 + Math.max(-50, Math.min(50, off?.cents ?? 0))}%`;
    $("tuner-meter").classList.toggle("in-tune", Boolean(off) && Math.abs(off.cents) <= 5);
    // The words change only when the answer does, so a screen reader is not flooded.
    $("tuner-status").textContent = !off ? "Match your string to this note"
      : Math.abs(off.cents) <= 5 ? "In tune"
      : near ? (off.cents < 0 ? "Too low: tighten the string" : "Too high: loosen the string")
      : off.cents < 0 ? `Too low for the ${name} string: tighten it` : `Too high for the ${name} string: loosen it`;
    $("tuner-strings").querySelectorAll("button").forEach((button, index) => button.classList.toggle("heard", Boolean(near) && index === off.string));
  }
  function clearTunerNote(status = "") {
    $("tuner-note").textContent = "–";
    $("tuner-hertz").textContent = "";
    $("tuner-needle").hidden = true;
    $("tuner-meter").classList.remove("in-tune");
    $("tuner-status").textContent = status;
    $("tuner-strings").querySelectorAll("button").forEach(button => button.classList.remove("heard"));
  }
  function stopTone() {
    if (tuner.tone) {
      const { oscillator, gain } = tuner.tone;
      gain.gain.setTargetAtTime(0, audio.currentTime, 0.02);
      oscillator.stop(audio.currentTime + 0.15);
      tuner.tone = null;
    }
    tuner.playing = -1;
    $("tuner-strings").querySelectorAll("button").forEach(button => button.setAttribute("aria-pressed", "false"));
  }
  // A string's note sounds until it is pressed again. Small speakers cannot play the low
  // strings' own pitch, so the tone carries overtones, which the ear hears as that pitch.
  function playString(index) {
    const again = tuner.playing === index;
    stopListening();
    stopTone();
    clearTunerNote();
    if (again || !openAudio()) return;
    const oscillator = audio.createOscillator(), filter = audio.createBiquadFilter(), gain = audio.createGain();
    const hertz = noteFrequency(tuner.strings[index].midi);
    oscillator.type = "sawtooth";
    oscillator.frequency.value = hertz;
    filter.type = "lowpass";
    filter.frequency.value = 1400;
    gain.gain.setValueAtTime(0, audio.currentTime);
    gain.gain.setTargetAtTime(0.22, audio.currentTime, 0.02);
    oscillator.connect(filter).connect(gain).connect(audio.destination);
    oscillator.start();
    tuner.tone = { oscillator, gain };
    tuner.playing = index;
    $("tuner-strings").children[index].setAttribute("aria-pressed", "true");
    showTunerNote(hertz);
  }
  function stopListening() {
    cancelAnimationFrame(tuner.frame);
    tuner.stream?.getTracks().forEach(track => track.stop());
    tuner.analyser?.source.disconnect();
    Object.assign(tuner, { stream: null, analyser: null, heard: [], listening: false });
    $("tuner-listen").setAttribute("aria-pressed", "false");
    $("tuner-listen").textContent = "Listen with the microphone";
  }
  function hear(time) {
    if (!tuner.analyser) return;
    tuner.frame = requestAnimationFrame(hear);
    if (time - tuner.checkedAt < 70) return;
    tuner.checkedAt = time;
    const { node, samples } = tuner.analyser;
    node.getFloatTimeDomainData(samples);
    const hertz = detectPitch(samples, audio.sampleRate);
    if (hertz) {
      // The middle of the last few readings; a single stray one does not move the needle.
      tuner.heard = [...tuner.heard.slice(-4), hertz];
      const steady = [...tuner.heard].sort((a, b) => a - b)[tuner.heard.length >> 1];
      showTunerNote(steady, nearestString(steady, tuner.strings));
      tuner.heardAt = time;
    } else if (time - tuner.heardAt > 1500 && tuner.heard.length) {
      tuner.heard = [];
      clearTunerNote("Play one string");
    }
  }
  async function listen() {
    if (tuner.listening) { stopListening(); clearTunerNote(); return; }
    stopTone();
    $("tuner-help").textContent = "";
    if (!navigator.mediaDevices?.getUserMedia || !openAudio()) {
      $("tuner-help").textContent = "The microphone is not available here. It needs HTTPS or localhost. The string buttons still play each note.";
      return;
    }
    tuner.listening = true;
    $("tuner-listen").setAttribute("aria-pressed", "true");
    $("tuner-listen").textContent = "Stop listening";
    clearTunerNote("Play one string");
    try {
      // The processing meant for speech would bend or swallow a held note.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      // The tuner may have been closed, or switched to a tone, while permission was asked.
      if (!tuner.listening || !$("tuner-dialog").open) { stream.getTracks().forEach(track => track.stop()); return; }
      const source = audio.createMediaStreamSource(stream), node = audio.createAnalyser();
      node.fftSize = 4096;
      source.connect(node);
      Object.assign(tuner, { stream, analyser: { node, source, samples: new Float32Array(node.fftSize) }, checkedAt: 0, heardAt: 0 });
      tuner.frame = requestAnimationFrame(hear);
    } catch {
      stopListening();
      clearTunerNote();
      $("tuner-help").textContent = "The microphone could not be used. Allow it for this site in the browser, then try again. The string buttons still play each note.";
    }
  }
  function stopTuner() {
    stopTone();
    stopListening();
  }
  $("tuner-button").addEventListener("click", () => {
    if (playing || countingIn) pauseScroll();
    // The song on screen may name its own tuning.
    const tuning = songTuning(["reader", "edit", "add"].includes(viewMode) ? content.value : "");
    tuner.strings = tuning.strings;
    const names = tuning.strings.map(string => string.name).join(" ");
    $("tuner-tuning").textContent = tuning.fromSong ? `This song’s tuning: ${names}` : `Standard tuning: ${names}`;
    $("tuner-strings").replaceChildren(...tuning.strings.map((string, index) => {
      const button = document.createElement("button");
      button.type = "button"; button.className = "button secondary"; button.textContent = string.name;
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", `Play ${string.name}, string ${6 - index}`);
      button.addEventListener("click", () => playString(index));
      return button;
    }));
    clearTunerNote();
    $("tuner-help").textContent = "";
    $("tuner-dialog").showModal();
  });
  $("tuner-listen").addEventListener("click", () => void listen());
  $("tuner-dialog").addEventListener("close", stopTuner);

  for (const dialog of document.querySelectorAll(".tool-dialog")) {
    dialog.querySelector(".tool-close").addEventListener("click", () => dialog.close());
    // A press on the backdrop, outside the dialog's content, closes it.
    dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  }

  // Light or dark: the device's setting unless Settings overrides it. index.html
  // applies the same rule before the first paint.
  const THEME_KEY = "songbook-screen/theme";
  const darkDevice = matchMedia("(prefers-color-scheme: dark)");
  let theme = null;
  try { theme = localStorage.getItem(THEME_KEY); } catch {}
  function applyTheme() {
    const choice = theme === "dark" || theme === "light" ? theme : "auto";
    if (choice === "dark" || (choice === "auto" && darkDevice.matches)) document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    document.querySelectorAll('input[name="theme"]').forEach(input => { input.checked = input.value === choice; });
  }
  darkDevice.addEventListener?.("change", applyTheme);
  document.querySelectorAll('input[name="theme"]').forEach(input => input.addEventListener("change", () => {
    theme = input.value === "auto" ? null : input.value;
    try {
      if (theme) localStorage.setItem(THEME_KEY, theme); else localStorage.removeItem(THEME_KEY);
    } catch {}
    applyTheme();
  }));
  applyTheme();

  window.addEventListener("hashchange", route);
  // Takes over the library when another tab has saved, so this tab's next save doesn't
  // undo it. The browser's notice of that save can be late, or missing in a background
  // tab, so this also runs whenever the tab is shown or focused, and it always reads
  // what is stored now.
  function syncLibrary() {
    let text, saved;
    try { text = localStorage.getItem(STORAGE_KEY); } catch { return; }
    if (!text || text === savedText) return;
    const shown = songs.find(song => song.id === currentId), unedited = !isDirty();
    try { readLibrary(saved = JSON.parse(text)); } catch { return; }
    savedText = text;
    otherDraft = unsavedElsewhere(saved.draft) ? saved.draft : null;
    const song = songs.find(entry => entry.id === currentId);
    if (shown && !song) {
      // The open song was deleted there. Only unsaved edits are worth keeping as a draft.
      if (unedited) setDraft({ title: "", content: "" }); else currentId = null;
    } else if (song && unedited && JSON.stringify(song) !== JSON.stringify(shown)) {
      showSong(song);
      scheduleRender();
    }
    renderLibrary();
    if (viewMode === "set") renderSetlist();
    if (viewMode === "reader" && currentSet) updateSetlistNav();
    updateTempoControls();
    // Leave a view whose song or setlist no longer exists.
    const setGone = currentSet && !setlists.some(set => set.id === currentSet.id);
    if (setGone || (shown && !song && (viewMode === "reader" || viewMode === "edit"))) route();
  }
  window.addEventListener("storage", event => {
    if (event.key === THEME_KEY) { theme = event.newValue; applyTheme(); }
    if (event.key === LEFT_HANDED_KEY) {
      $("left-handed").checked = leftHanded = event.newValue === "1";
      document.body.classList.toggle("left-handed", leftHanded);
    }
    if (event.key === PAGE_BUTTONS_KEY) showPageButtons(event.newValue === "1");
    if (event.key === STORAGE_KEY) syncLibrary();
  });
  window.addEventListener("focus", () => { syncLibrary(); syncSoon(); });
  if ("ResizeObserver" in window) new ResizeObserver(scheduleRender).observe(view);
  // Re-measure once the bundled song font arrives, so widths match what is shown.
  if (document.fonts?.ready) document.fonts.ready.then(scheduleRender);
  try {
    // A measurement that was cut short must not keep the storage filled.
    localStorage.removeItem(PROBE_KEY);
    capacity = Number(localStorage.getItem(CAPACITY_KEY)) || 0;
  } catch {}
  // Sync. The library stays on the device and works offline; a sync merges it with the
  // copy in Drive both ways. Changes sync a moment after they are saved, and the app also
  // syncs when it opens or comes back into view. Google's access lasts about an hour, after
  // which it needs a tap on Sync, as a browser may only open Google's window for a tap.
  const tokenValid = () => Boolean(syncToken?.value) && syncToken.expiresAt > Date.now() + 60_000;
  function keepSync() {
    try {
      if (syncState) localStorage.setItem(SYNC_KEY, JSON.stringify(syncState)); else localStorage.removeItem(SYNC_KEY);
      if (syncToken) sessionStorage.setItem(TOKEN_KEY, JSON.stringify(syncToken)); else sessionStorage.removeItem(TOKEN_KEY);
    } catch {}
  }
  // The library as stored on this device now, which may be newer than this tab's copy.
  function storedLibrary() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch {}
    const library = parseSyncFile(JSON.stringify({ format: "songbook-screen/sync/v1", songs: saved.songs ?? [], setlists: saved.setlists ?? [], deleted: saved.deleted }));
    return { saved, library };
  }
  function showSyncStatus() {
    const connected = Boolean(GOOGLE_CLIENT_ID && syncState);
    const at = syncState?.syncedAt && new Date(syncState.syncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const status = !GOOGLE_CLIENT_ID ? "Sync is not set up in this copy of the app yet: it needs a Google client ID."
      : syncActivity || (!syncState ? "Not connected. Your library is only on this device."
      : syncProblem ? `Sync failed. ${syncProblem} Your songs are safe on this device.`
      : syncWaiting ? "Google needs you to confirm again: press Sync now."
      : at ? `Synced with Google Drive at ${at}.` : "Connected to Google Drive.");
    $("sync-status").textContent = status;
    $("sync-connect").hidden = connected;
    $("sync-connect").disabled = !GOOGLE_CLIENT_ID || Boolean(syncActivity);
    $("sync-now").hidden = $("sync-disconnect").hidden = !connected;
    $("sync-now").disabled = Boolean(syncRun);
    $("sync-button").hidden = !connected || !["home", "set"].includes(viewMode);
    $("sync-button").title = status;
    $("sync-button").classList.toggle("is-syncing", Boolean(syncRun));
    $("sync-dot").hidden = !(syncWaiting || syncProblem);
  }
  async function syncNow() {
    if (!GOOGLE_CLIENT_ID || !syncState) return;
    if (syncRun) { syncAgain = true; return syncRun; }
    if (!tokenValid()) { syncWaiting = true; showSyncStatus(); return; }
    syncRun = (async () => {
      syncWaiting = false;
      syncProblem = "";
      syncActivity = "Syncing…";
      showSyncStatus();
      try {
        const token = syncToken.value, { library: local } = storedLibrary(), joining = !syncState.joined;
        const id = await findLibraryFile(token);
        const text = id && await readLibraryFile(token, id);
        let merged = local;
        if (!text) await createLibraryFile(token, syncFile(local));
        else {
          // A file that is not a library stops here, before anything is changed.
          let remote;
          try { remote = parseSyncFile(text); } catch {
            throw new DriveError(`“${FILE_NAME}” in your Drive is not a library this app can read, so nothing was changed.`);
          }
          const base = joining ? joinLibraries(local, remote) : local;
          merged = mergeLibraries(base, remote);
          if (syncFile(merged) !== syncFile(remote)) await writeLibraryFile(token, id, syncFile(merged));
          if (joining) {
            // Songs and setlists that took Drive's ids are the same ones under a new name.
            const renamed = new Map([...local.songs, ...local.setlists].map((item, index) => [item.id, [...base.songs, ...base.setlists][index].id]));
            if (renamed.has(currentId)) currentId = renamed.get(currentId);
            if (currentSet && renamed.has(currentSet.id)) currentSet = { ...currentSet, id: renamed.get(currentSet.id) };
          }
        }
        // Whatever was saved here while Drive was answering is merged in as well.
        const now = storedLibrary(), result = joining ? merged : mergeLibraries(now.library, merged);
        if (syncFile(result) !== syncFile(now.library)) {
          try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...now.saved, ...result })); } catch {
            throw new DriveError("This device's storage is full, so the synced songs could not be kept here.");
          }
          // Taken in as another tab's save would be, keeping any unsaved edits.
          syncLibrary();
        }
        syncState = { joined: true, syncedAt: Date.now() };
      } catch (error) {
        if (error.status === 401) { syncToken = null; syncWaiting = true; }
        else syncProblem = error instanceof DriveError ? error.message : "Something went wrong while syncing.";
      } finally {
        keepSync();
        syncRun = null;
        syncActivity = "";
        showSyncStatus();
        if (syncAgain) { syncAgain = false; scheduleSync(); }
      }
    })();
    return syncRun;
  }
  function scheduleSync() {
    if (!GOOGLE_CLIENT_ID || !syncState) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => void syncNow(), 1500);
  }
  // At most every half minute, as the app changes screen or comes back into view.
  function syncSoon() {
    if (syncState && !syncRun && Date.now() - (syncState.syncedAt || 0) > 30_000) void syncNow();
  }
  // A tap: Google's window may open, if its access has run out.
  async function syncByTap(connecting = false) {
    try {
      if (!tokenValid()) {
        syncActivity = "Waiting for Google…";
        showSyncStatus();
        await loadGoogle();
        syncToken = await requestToken(GOOGLE_CLIENT_ID, { again: !connecting });
        if (connecting) syncState = { joined: false, syncedAt: 0 };
        keepSync();
      }
      syncActivity = "";
      await syncNow();
    } catch (error) {
      syncActivity = "";
      syncProblem = error.message;
      showSyncStatus();
    }
  }
  $("sync-connect").addEventListener("click", () => void syncByTap(true));
  $("sync-now").addEventListener("click", () => void syncByTap());
  // In the library there is no status line, so a press spins for at least one turn, then says how it went.
  $("sync-button").addEventListener("click", async () => {
    const button = $("sync-button");
    button.classList.add("is-pressed");
    await Promise.all([syncByTap(), new Promise(done => setTimeout(done, 1000))]);
    button.classList.remove("is-pressed");
    if (syncProblem) notify(`Sync failed. ${syncProblem}`, true);
    else if (syncWaiting) notify("Google needs you to confirm again: press Sync.", true);
    else if (syncState?.syncedAt) notify("Synced with Google Drive.");
  });
  // Only this device forgets the connection. Removing the app's access for every device is
  // done in the Google Account, under third-party access.
  $("sync-disconnect").addEventListener("click", () => {
    clearTimeout(syncTimer);
    syncState = syncToken = null;
    syncProblem = "";
    syncWaiting = false;
    keepSync();
    showSyncStatus();
  });

  // Back online, a sync that failed for want of a connection tries again.
  window.addEventListener("online", () => { if (syncProblem) void syncNow(); });

  restore(); updateTempoControls(); renderLibrary();
  // The first sync starts before the first screen, which would otherwise start one too.
  if (syncState && GOOGLE_CLIENT_ID) {
    loadGoogle().catch(() => {});
    void syncNow();
  }
  route();
  showSyncStatus();
  // The page names the version it belongs to, so this is always the one running, online or
  // not. The device remembers the last version it ran, to say when that has changed.
  const VERSION_KEY = "songbook-screen/version", version = document.documentElement.dataset.version || "";
  if (version) {
    $("app-version").textContent = `Songbook Screen ${formatVersion(version)}`;
    $("app-version").hidden = false;
    $("footer-version").textContent = ` · ${formatVersion(version)}`;
    let seen = null;
    try {
      seen = localStorage.getItem(VERSION_KEY);
      localStorage.setItem(VERSION_KEY, version);
    } catch {}
    if (seen && seen !== version) notify(`Updated to version ${formatVersion(version)}.`);
  }
  // Measuring writes a few megabytes, so it waits until the app has settled.
  if (!capacity) setTimeout(measureCapacity, 3000);
  // Ask the browser to protect this origin's storage from eviction.
  navigator.storage?.persist?.().catch(() => {});
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    const status = $("offline-status");
    const failOffline = () => {
      status.textContent = "Offline support unavailable.";
      notify("Offline support could not be enabled. Your song remains available on this page.", true);
    };
    status.textContent = "Preparing offline access…";
    // When an updated service worker takes over, reload so the page runs the
    // new version instead of mixing old scripts with a new server.
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) { updateWaiting = true; applyUpdate(); }
      hadController = true;
    });
    navigator.serviceWorker.register("service-worker.js").then(registration => {
      registered = registration;
      const watch = worker => {
        if (!worker) return;
        const check = () => {
          if (worker.state === "redundant" && !registration.active) failOffline();
          // Installed while an earlier version is in charge: an update waiting for its turn.
          if (worker.state === "installed" && registration.active) { updateReady = worker; applyUpdate(); }
        };
        worker.addEventListener("statechange", check);
        check();
      };
      watch(registration.installing);
      watch(registration.waiting);
      registration.addEventListener("updatefound", () => watch(registration.installing));
      return navigator.serviceWorker.ready;
    }).then(() => { status.textContent = "Ready for offline use."; }).catch(failOffline);
  } else {
    $("offline-status").textContent = "Offline use requires HTTPS or localhost.";
  }
}
