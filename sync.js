// Keeping the library the same on several devices. Each song and setlist carries the time
// it last changed, and the library remembers when each removed one was deleted. Merging
// two libraries keeps the newest version of everything and drops what was deleted after
// its last change, so merging in any order, any number of times, gives the same result.

export const SYNC_FORMAT = "songbook-screen/sync/v1";
const KINDS = ["songs", "setlists"];
const time = item => Number(item.updatedAt) || 0;
const withoutTime = ({ updatedAt, ...rest }) => JSON.stringify(rest);
const sortedKeys = object => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));

// What each song and setlist was when last stored, to tell which ones a save changes.
export function storedItems(library) {
  return new Map(KINDS.flatMap(kind => library[kind].map(item => [`${kind}:${item.id}`, withoutTime(item)])));
}

// Stamps the songs and setlists that differ from `stored` with `now`, and records the ones
// that are gone as deleted at `now`. Returns what is stored after this save, and whether
// anything changed.
export function recordChanges(stored, library, now) {
  library.deleted ??= {};
  let changed = false;
  for (const kind of KINDS) {
    const deleted = library.deleted[kind] ??= {}, present = new Set();
    for (const item of library[kind]) {
      present.add(item.id);
      if (stored.get(`${kind}:${item.id}`) !== withoutTime(item)) { item.updatedAt = now; changed = true; }
      delete deleted[item.id];
    }
    for (const key of stored.keys()) {
      const [itemKind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
      if (itemKind === kind && !present.has(id)) { deleted[id] = now; changed = true; }
    }
  }
  return { stored: storedItems(library), changed };
}

// The newer of two versions of the same item; a tie goes the same way on every device.
const newer = (one, other) => time(one) > time(other) || (time(one) === time(other) && withoutTime(one) > withoutTime(other));

export function mergeLibraries(local, remote) {
  const merged = { deleted: {} };
  for (const kind of KINDS) {
    const gone = {};
    for (const source of [local, remote]) {
      for (const [id, at] of Object.entries(source.deleted?.[kind] ?? {})) gone[id] = Math.max(gone[id] ?? 0, Number(at) || 0);
    }
    const chosen = new Map();
    for (const item of [...local[kind], ...remote[kind]]) {
      if (!chosen.has(item.id) || newer(item, chosen.get(item.id))) chosen.set(item.id, item);
    }
    merged[kind] = [...chosen.values()].filter(item => !(item.id in gone) || time(item) > gone[item.id]);
    for (const item of merged[kind]) delete gone[item.id];
    merged.deleted[kind] = sortedKeys(gone);
  }
  // A setlist only lists songs that are still in the library.
  const songIds = new Set(merged.songs.map(song => song.id));
  merged.setlists = merged.setlists.map(set => set.songIds.every(id => songIds.has(id)) ? set : { ...set, songIds: set.songIds.filter(id => songIds.has(id)) });
  return { songs: merged.songs, setlists: merged.setlists, deleted: merged.deleted };
}

// A device's first sync: songs it made itself that are identical to songs already in Drive,
// by title and text, take Drive's ids, and so do setlists with the same name and songs.
// The merge then sees them as one. Songs that differ in any way are both kept.
export function joinLibraries(device, drive) {
  const songIds = new Map(), taken = new Set();
  const songs = device.songs.map(song => {
    const twin = drive.songs.find(other => !taken.has(other.id) && other.title === song.title && other.content === song.content);
    if (!twin) return song;
    taken.add(twin.id);
    songIds.set(song.id, twin.id);
    return { ...song, id: twin.id };
  });
  const setIds = new Set();
  const setlists = device.setlists.map(set => {
    const mapped = { ...set, songIds: set.songIds.map(id => songIds.get(id) ?? id) };
    const twin = drive.setlists.find(other => !setIds.has(other.id) && other.name === mapped.name && JSON.stringify(other.songIds) === JSON.stringify(mapped.songIds));
    if (twin) { setIds.add(twin.id); mapped.id = twin.id; }
    return mapped;
  });
  return { songs, setlists, deleted: device.deleted ?? { songs: {}, setlists: {} } };
}

export const syncFile = library => JSON.stringify({ format: SYNC_FORMAT, songs: library.songs, setlists: library.setlists, deleted: library.deleted }, null, 1);

export function parseSyncFile(text) {
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!data || data.format !== SYNC_FORMAT || !Array.isArray(data.songs)) throw new Error("This is not a Songbook Screen library file.");
  const deleted = {};
  for (const kind of KINDS) {
    const entries = Object.entries(data.deleted?.[kind] ?? {}).filter(([, at]) => Number.isFinite(at));
    deleted[kind] = Object.fromEntries(entries);
  }
  return {
    songs: data.songs.filter(song => song && typeof song.id === "string" && typeof song.title === "string" && typeof song.content === "string"),
    setlists: (Array.isArray(data.setlists) ? data.setlists : [])
      .filter(set => set && typeof set.id === "string" && typeof set.name === "string" && Array.isArray(set.songIds)),
    deleted,
  };
}
