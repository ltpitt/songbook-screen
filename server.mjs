import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TAB_TYPES = ["Chords", "Tab", "Bass"];
// The only files (or folders) a browser needs. The Pages build publishes the same set.
export const PUBLIC_FILES = [
  "index.html", "styles.css", "app.js", "chords.js", "tuner.js", "sync.js", "drive.js", "pdf-import.js", "manifest.webmanifest", "service-worker.js",
  "icons", "fonts",
  "node_modules/pdfjs-dist/legacy/build/pdf.min.mjs",
  "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  "node_modules/pdfjs-dist/standard_fonts",
  "node_modules/pdfjs-dist/cmaps",
  "node_modules/pdfjs-dist/LICENSE",
  "node_modules/@tombatossals/chords-db/lib/guitar.json",
  "node_modules/@tombatossals/chords-db/LICENSE",
];
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".pfb": "application/octet-stream", ".ttf": "font/ttf",
  ".bcmap": "application/octet-stream", ".wasm": "application/wasm", ".woff2": "font/woff2",
};

// The version of the app in `root` as Git describes it: the latest release tag, how many
// commits follow it and the last commit, as in "v1.0.0-2-g7e978e9", with "-dirty" when
// files have changed since. null when the folder is not under Git.
export async function appVersion(root) {
  const git = (...args) => new Promise((done, fail) =>
    execFile("git", args, { cwd: root, encoding: "utf8" }, (error, output) => error ? fail(error) : done(output.trim())));
  try {
    const [version, commit] = await Promise.all([git("describe", "--tags", "--match", "v[0-9]*", "--always", "--dirty"), git("rev-parse", "HEAD")]);
    return { version, commit };
  } catch {
    return null;
  }
}

// Names the version on the page's <html> element, where the app reads it.
export const withVersion = (html, version) => html.replace('<html lang="en"', `<html lang="en" data-version="${version.replace(/[^\w.+-]/g, "")}"`);

export function parseDownloadRequest(body) {
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 200) throw new Error("Enter a song to search for (up to 200 characters).");
  const type = body.type || "";
  if (type && !TAB_TYPES.includes(type)) throw new Error(`Type must be one of: ${TAB_TYPES.join(", ")}.`);
  return { query, type };
}

// Turns one line of ugpdf's console output into a progress event for the browser.
export function parseUgpdfLine(line) {
  if (/Searching:/.test(line)) return { type: "progress", step: "search" };
  let match = line.match(/✓ Selected:\s*(.+?)\s*(?:\(official\))?$/);
  if (match) return { type: "progress", step: "selected", title: match[1] };
  match = line.match(/Type:\s*(.+?)\s+Rating:\s*★?([\d.]+)\s+Votes:\s*(\S+)/);
  if (match) return { type: "progress", step: "details", kind: match[1], rating: match[2], votes: match[3] };
  if (/Generating PDF|Fetching text/.test(line)) return { type: "progress", step: "generate" };
  return null;
}

// Song titles from downloads look like "Oasis – Wonderwall (ver 3)"; search engines want just the words.
export function bpmQuery(title) {
  return String(title || "").replace(/\((?:ver(?:sion)?\s*\d+|official|acoustic|live)\)/gi, " ")
    .replace(/[–—-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

// "Oasis – Wonderwall (ver 3)" → { artist: "Oasis", title: "Wonderwall" }; null if there's no artist part.
export function splitSongTitle(query) {
  const match = /^(.+?)\s+[–—-]\s+(.+)$/.exec(String(query || "").trim());
  if (!match || match[0].length > 200) return null;
  const title = match[2].replace(/\s*\((?:ver(?:sion)?\s*\d+|official)\)$/i, "").trim();
  return title ? { artist: match[1], title } : null;
}

const nameKey = value => String(value ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

// "1979 - Remastered 2012" and "Daughter (Remastered)" are the same recording as "1979" and
// "Daughter"; live versions, demos and mixes are not, as their tempo can differ.
const sameRecording = /\s*(?:\s[-–]\s|[([])\s*(?:\d{4}\s+)?(?:remaster(?:ed)?|album version|single version|mono|stereo)(?:\s+(?:\d{4}|version))*\s*[)\]]?$/i;
const recordingKey = value => {
  let key = nameKey(value), shorter;
  while ((shorter = key.replace(sameRecording, "")) !== key) key = shorter;
  return key;
};

// A tempo is filled in automatically from the first source, in order, that lists the exact
// artist and title with tempos within 2 BPM of each other. Sources are fallbacks for each
// other: SongBPM's tempos are the more dependable, Deezer's are sometimes halved or doubled.
// Guitar tab titles such as "Special K Acoustic" name an arrangement of the original song.
const BPM_SOURCES = ["SongBPM", "Deezer"];
export function suggestedBpm(results, artist, title) {
  const wanted = recordingKey(title.replace(/\s*(?:\(acoustic\)|\bacoustic)$/i, "")) || recordingKey(title);
  for (const source of BPM_SOURCES) {
    const tempos = results.filter(result => result.source === source &&
      nameKey(result.artist) === nameKey(artist) && recordingKey(result.title) === wanted).map(result => result.bpm);
    if (!tempos.length) continue;
    if (Math.max(...tempos) - Math.min(...tempos) > 2) return null;
    return Math.round(tempos.reduce((sum, value) => sum + value, 0) / tempos.length);
  }
  return null;
}

const decodeEntities = text => text.replace(/&(amp|quot|#39|apos|lt|gt);/g, (_, name) =>
  ({ amp: "&", quot: '"', "#39": "'", apos: "'", lt: "<", gt: ">" })[name]);
const plain = html => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

// songbpm.com search results: each is a link holding artist, title, key, duration and BPM.
function* songBpmRows(html) {
  for (const [, block] of html.matchAll(/<a[^>]+href="\/@[^"]+"[^>]*>([\s\S]*?)<\/a>/g)) {
    const [artist, title] = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(match => plain(match[1]));
    if (artist && title) yield { artist, title, block };
  }
}

export function parseSongBpm(html) {
  const results = [];
  for (const { artist, title, block } of songBpmRows(html)) {
    const bpm = Number(block.match(/>\s*BPM\s*<\/span>\s*<span[^>]*>\s*(\d+(?:\.\d+)?)\s*</)?.[1]);
    if (bpm > 0) results.push({ source: "SongBPM", artist, title, bpm: Math.round(bpm) });
  }
  return results;
}

export function ugpdfError(output) {
  return output.split(/\r?\n/).map(line => line.match(/✗\s*(.+)$/)).filter(Boolean).pop()?.[1].trim() || "";
}

function run(command, args, { timeout, signal, onLine = () => {} }) {
  return new Promise(resolvePromise => {
    let output = "", pending = "";
    const child = spawn(command, args, {
      // Unbuffered output lets progress lines reach the browser as they happen.
      env: { ...process.env, COLUMNS: "1000", NO_COLOR: "1", TERM: "dumb", PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
      signal,
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      output += chunk;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("error", error => resolvePromise({ code: null, output, error }));
    child.on("close", code => { if (pending) onLine(pending); resolvePromise({ code, output }); });
  });
}

export function createSongbookServer({ root = fileURLToPath(new URL(".", import.meta.url)), publicFiles = PUBLIC_FILES, ugpdf = "ugpdf", timeout = 180_000, attempts = 3, fetch: fetchImpl = globalThis.fetch, musicBrainzDelay = 1100 } = {}) {
  root = resolve(root);
  let busy = false;
  let available = null;
  let textMode = false;

  async function ugpdfAvailable() {
    if (available === null) {
      const result = await run(ugpdf, ["--help"], { timeout: 15_000 });
      available = result.code === 0;
      // ugpdf 1.1+ can fetch the tab as plain text, which is faster and keeps
      // the original chord alignment; older versions only produce a PDF.
      textMode = available && /--format/.test(result.output);
    }
    return available;
  }

  function sendJson(res, status, data) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  }

  async function readJson(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 10_000) throw new Error("Request is too large.");
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Error("Request must be JSON."); }
  }

  async function download(req, res) {
    // Requiring JSON forces a CORS preflight, which this server never approves, so other sites can't trigger downloads.
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return sendJson(res, 415, { error: "Request must be JSON." });
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return sendJson(res, 403, { error: "Forbidden." });
    let request;
    try { request = parseDownloadRequest(await readJson(req)); } catch (error) { return sendJson(res, 400, { error: error.message }); }
    if (busy) return sendJson(res, 409, { error: "Another download is in progress. Try again when it finishes." });
    busy = true;
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    const send = event => { if (!abort.signal.aborted) res.write(`${JSON.stringify(event)}\n`); };
    let directory;
    try {
      await ugpdfAvailable();
      const useText = textMode;
      directory = await mkdtemp(join(tmpdir(), "songbook-"));
      const file = join(directory, useText ? "song.txt" : "song.pdf");
      const args = ["-o", file, ...(useText ? ["--format", "text"] : []), ...(request.type ? ["-t", request.type] : []), "--", request.query];
      for (let attempt = 1; ; attempt++) {
        let title = "";
        const result = await run(ugpdf, args, {
          timeout, signal: abort.signal,
          onLine: line => {
            const event = parseUgpdfLine(line);
            if (event?.step === "selected") title = event.title;
            if (event) send(event);
          },
        });
        if (abort.signal.aborted) return;
        if (result.error?.code === "ENOENT") {
          available = false;
          return send({ type: "error", error: "ugpdf is not installed or not on PATH." });
        }
        if (result.code === 0) {
          if (useText) return send({ type: "done", title: title || request.query, text: await readFile(file, "utf8") });
          const pdf = await readFile(file);
          return send({ type: "done", title: title || request.query, pdf: pdf.toString("base64") });
        }
        const error = ugpdfError(result.output);
        // Ultimate Guitar intermittently blocks a request; a fresh attempt usually works.
        const retryable = /^(PDF generation|Search|Text fetch) failed/.test(error);
        if (attempt >= attempts || !retryable) {
          const message = retryable
            ? `Ultimate Guitar didn't respond after ${attempt} ${attempt === 1 ? "try" : "tries"}. Wait a minute, then try again. (${error})`
            : error || (result.code === null ? "The download timed out." : "The download failed.");
          return send({ type: "error", error: message });
        }
        send({ type: "progress", step: "retry", attempt: attempt + 1, attempts, reason: error });
      }
    } catch (error) {
      send({ type: "error", error: error.message || "The download failed." });
    } finally {
      busy = false;
      res.end();
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  const get = (url, options = {}) => fetchImpl(url, { ...options, signal: AbortSignal.timeout(8000),
    headers: { "User-Agent": "Mozilla/5.0 (songbook-screen)", ...options.headers } });
  const searchSongBpm = query => get("https://songbpm.com/searches", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ query }).toString(),
  });
  const searchDeezer = (query, limit) => get(`https://api.deezer.com/search?limit=${limit}&q=${encodeURIComponent(query)}`);
  // MusicBrainz allows one request per second, so calls queue up behind each other.
  // It also answers 503 when busy; those are retried twice.
  let musicBrainzQueue = Promise.resolve();
  const pauseMusicBrainz = () => new Promise(done => setTimeout(done, musicBrainzDelay));
  const musicBrainz = path => {
    const call = musicBrainzQueue.then(async () => {
      for (let attempt = 1; ; attempt++) {
        const response = await get(`https://musicbrainz.org/ws/2/${path}`, {
          headers: { "User-Agent": "SongbookScreen/1.0 (https://github.com/ltpitt/songbook-screen)" },
        });
        if (response.status !== 503 || attempt === 3) return response;
        await pauseMusicBrainz();
      }
    });
    musicBrainzQueue = call.catch(() => {}).then(pauseMusicBrainz);
    return call;
  };
  const expectOk = (response, source) => {
    if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}`);
    return response;
  };
  const quote = value => `"${value.replace(/["\\]/g, "\\$&")}"`;

  // Online tempos are sometimes doubled or halved, so the user picks a suggestion.
  async function findBpm(query) {
    const songBpm = async () => {
      const response = await searchSongBpm(query);
      return response.ok ? parseSongBpm(await response.text()).slice(0, 4) : [];
    };
    const deezer = async () => {
      const response = await searchDeezer(query, 3);
      const tracks = response.ok ? (await response.json()).data || [] : [];
      const details = await Promise.all(tracks.map(track =>
        get(`https://api.deezer.com/track/${encodeURIComponent(track.id)}`).then(r => r.ok ? r.json() : null).catch(() => null)));
      return details.filter(track => Number(track?.bpm) > 0).map(track =>
        ({ source: "Deezer", artist: track.artist?.name || "", title: track.title || "", bpm: Math.round(track.bpm) }));
    };
    const settled = await Promise.allSettled([songBpm(), deezer()]);
    const seen = new Set();
    return settled.flatMap(result => result.status === "fulfilled" ? result.value : []).filter(result => {
      const key = `${result.bpm}|${result.title.toLowerCase()}|${result.artist.toLowerCase()}`;
      if (seen.has(key) || result.bpm < 30 || result.bpm > 300) return false;
      seen.add(key);
      return true;
    }).slice(0, 6);
  }

  async function bpm(req, res) {
    const raw = new URL(req.url, "http://localhost").searchParams.get("q");
    const query = bpmQuery(raw);
    if (!query) return sendJson(res, 400, { error: "Give the song a title first." });
    const results = await findBpm(query), song = splitSongTitle(raw);
    sendJson(res, 200, { query, results, suggested: song ? suggestedBpm(results, song.artist, song.title) : null });
  }

  async function songLength(req, res) {
    const song = splitSongTitle(new URL(req.url, "http://localhost").searchParams.get("q"));
    if (!song) return sendJson(res, 400, { error: "Use Artist – Song title to find a length online." });
    const { artist, title } = song;

    const terms = `${artist} ${title}`;
    const matches = (name, track) => nameKey(name) === nameKey(artist) && nameKey(track) === nameKey(title);
    const settled = await Promise.allSettled([
      (async () => {
        const { data } = await expectOk(await searchDeezer(terms, 10), "Deezer").json();
        if (!Array.isArray(data)) throw new Error("Deezer did not return search results");
        return data.filter(track => matches(track.artist?.name, track.title)).map(track => track.duration);
      })(),
      (async () => {
        const html = await expectOk(await searchSongBpm(terms), "SongBPM").text();
        return [...songBpmRows(html)].filter(row => matches(row.artist, row.title)).map(({ block }) => {
          const time = block.match(/>\s*Duration\s*<\/span>\s*<span[^>]*>\s*(\d+):([0-5]\d)\s*</);
          return time ? Number(time[1]) * 60 + Number(time[2]) : null;
        });
      })(),
      (async () => {
        const params = new URLSearchParams({ query: `recording:${quote(title)} AND artist:${quote(artist)}`, limit: "10", fmt: "json" });
        const { recordings } = await expectOk(await musicBrainz(`recording/?${params}`), "MusicBrainz").json();
        if (!Array.isArray(recordings)) throw new Error("MusicBrainz did not return search results");
        return recordings.filter(track => !track.disambiguation && matches(
          track["artist-credit"]?.map(credit => `${credit.name}${credit.joinphrase || ""}`).join(""), track.title))
          .map(track => Number.isSafeInteger(track.length) ? Math.round(track.length / 1000) : null);
      })(),
    ]);
    for (const result of settled) {
      if (result.status === "rejected") console.warn("Song length source failed:", result.reason.message);
    }
    // Let each source abstain if it has conflicting recordings under the same name.
    const agree = lengths => lengths.length > 0 && Math.max(...lengths) - Math.min(...lengths) <= 5;
    const lengths = settled.flatMap(result => {
      if (result.status !== "fulfilled") return [];
      const candidates = result.value.filter(value => Number.isSafeInteger(value) && value > 0);
      return agree(candidates) ? [candidates[0]] : [];
    });
    if (agree(lengths)) return sendJson(res, 200, { lengthSeconds: lengths[0] });
    if (settled.every(result => result.status === "rejected")) {
      return sendJson(res, 502, { error: "Couldn’t look up song length. Try again or enter it by hand." });
    }
    sendJson(res, 200, { lengthSeconds: null });
  }

  // Genre belongs to the artist on MusicBrainz (curated genres, most votes first);
  // Deezer's album genre is the fallback.
  async function genre(req, res) {
    const song = splitSongTitle(new URL(req.url, "http://localhost").searchParams.get("q"));
    if (!song) return sendJson(res, 400, { error: "Use Artist – Song title to find a genre online." });
    const { artist, title } = song;
    const settled = await Promise.allSettled([
      (async () => {
        const params = new URLSearchParams({ query: `artist:${quote(artist)}`, limit: "5", fmt: "json" });
        const { artists } = await expectOk(await musicBrainz(`artist/?${params}`), "MusicBrainz").json();
        if (!Array.isArray(artists)) throw new Error("MusicBrainz did not return search results");
        // Results come best match first; several artists can share a name.
        const found = artists.find(entry => nameKey(entry.name) === nameKey(artist));
        if (!found) return null;
        const { genres } = await expectOk(await musicBrainz(`artist/${encodeURIComponent(found.id)}?inc=genres&fmt=json`), "MusicBrainz").json();
        const top = (Array.isArray(genres) ? genres : []).filter(entry => typeof entry?.name === "string" && entry.count > 0)
          .sort((a, b) => b.count - a.count)[0];
        return top ? top.name.replace(/(^|[\s/&])\p{Ll}/gu, letter => letter.toUpperCase()) : null;
      })(),
      (async () => {
        const { data } = await expectOk(await searchDeezer(`${artist} ${title}`, 10), "Deezer").json();
        if (!Array.isArray(data)) throw new Error("Deezer did not return search results");
        const track = data.find(entry => nameKey(entry.artist?.name) === nameKey(artist) && nameKey(entry.title) === nameKey(title));
        if (!track?.album?.id) return null;
        const album = await expectOk(await get(`https://api.deezer.com/album/${encodeURIComponent(track.album.id)}`), "Deezer").json();
        return album.genres?.data?.[0]?.name || null;
      })(),
    ]);
    for (const result of settled) {
      if (result.status === "rejected") console.warn("Genre source failed:", result.reason.message);
    }
    const found = settled.map(result => result.status === "fulfilled" ? result.value : null)
      .find(value => typeof value === "string" && value.trim() && value.trim().length <= 60);
    if (found) return sendJson(res, 200, { genre: found.trim() });
    if (settled.every(result => result.status === "rejected")) {
      return sendJson(res, 502, { error: "Couldn’t look up genre. Try again or enter it by hand." });
    }
    sendJson(res, 200, { genre: null });
  }

  async function serveStatic(req, res) {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`);
    const parts = file.slice(root.length + 1).split(sep);
    // The folder may hold notes, logs and source; only the listed files and folders are served.
    const listed = publicFiles.some(entry => entry.split("/").every((part, index) => parts[index] === part));
    if (!file.startsWith(root + sep) || !listed || parts.some(part => part.startsWith("."))) {
      res.writeHead(404).end("Not found");
      return;
    }
    try {
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      let body = await readFile(file);
      const version = file === resolve(root, "index.html") && (await appVersion(root))?.version;
      if (version) body = withVersion(body.toString("utf8"), version);
      res.writeHead(200, { "Content-Type": MIME[extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      res.writeHead(404).end("Not found");
    }
  }

  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, "http://localhost");
      if (pathname === "/api/status" && req.method === "GET") return sendJson(res, 200, { ugpdf: await ugpdfAvailable() });
      if (pathname === "/api/download" && req.method === "POST") return await download(req, res);
      if (pathname === "/api/bpm" && req.method === "GET") return await bpm(req, res);
      if (pathname === "/api/song-length" && req.method === "GET") return await songLength(req, res);
      if (pathname === "/api/genre" && req.method === "GET") return await genre(req, res);
      if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "Not found." });
      if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
      await serveStatic(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(400).end("Bad request");
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8000;
  const host = process.env.HOST || "127.0.0.1";
  // Fall back to a sibling clone of ultimateguitar-tab-to-pdf installed in its own venv.
  const sibling = fileURLToPath(new URL("../ultimateguitar-tab-to-pdf/.venv/bin/ugpdf", import.meta.url));
  const ugpdf = process.env.UGPDF || (existsSync(sibling) ? sibling : "ugpdf");
  createSongbookServer({ ugpdf }).listen(port, host, () => {
    const local = host === "127.0.0.1" || host === "0.0.0.0" || host === "::" ? "localhost" : host;
    console.log(`Songbook Screen: http://${local}:${port}/`);
    if (host === "0.0.0.0" || host === "::") {
      for (const interfaces of Object.values(networkInterfaces())) {
        for (const info of interfaces || []) {
          if (info.family === "IPv4" && !info.internal) console.log(`On your network: http://${info.address}:${port}/`);
        }
      }
    }
    console.log(`Using ugpdf: ${ugpdf}`);
  });
}
