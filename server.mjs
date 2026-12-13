import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TAB_TYPES = ["Chords", "Tab", "Bass"];
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".pfb": "application/octet-stream", ".ttf": "font/ttf",
  ".bcmap": "application/octet-stream", ".wasm": "application/wasm", ".woff2": "font/woff2",
};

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

const decodeEntities = text => text.replace(/&(amp|quot|#39|apos|lt|gt);/g, (_, name) =>
  ({ amp: "&", quot: '"', "#39": "'", apos: "'", lt: "<", gt: ">" })[name]);
const plain = html => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

// songbpm.com search results: each is a link holding artist, title, key, duration and BPM.
export function parseSongBpm(html) {
  const results = [];
  for (const [, block] of html.matchAll(/<a[^>]+href="\/@[^"]+"[^>]*>([\s\S]*?)<\/a>/g)) {
    const texts = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(match => plain(match[1]));
    const bpm = Number(block.match(/>\s*BPM\s*<\/span>\s*<span[^>]*>\s*(\d+(?:\.\d+)?)\s*</)?.[1]);
    if (texts.length >= 2 && bpm > 0) results.push({ source: "SongBPM", artist: texts[0], title: texts[1], bpm: Math.round(bpm) });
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

export function createSongbookServer({ root = fileURLToPath(new URL(".", import.meta.url)), ugpdf = "ugpdf", timeout = 180_000, attempts = 3, fetch: fetchImpl = globalThis.fetch } = {}) {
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

  // Asks free, keyless sources for a tempo. Results are suggestions the user
  // picks from: online tempos are sometimes doubled or halved.
  async function findBpm(query) {
    const get = (url, options = {}) => fetchImpl(url, { ...options, signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "Mozilla/5.0 (songbook-screen)", ...options.headers } });
    const songBpm = async () => {
      const response = await get("https://songbpm.com/searches", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ query }).toString(),
      });
      return response.ok ? parseSongBpm(await response.text()).slice(0, 4) : [];
    };
    const deezer = async () => {
      const response = await get(`https://api.deezer.com/search?limit=3&q=${encodeURIComponent(query)}`);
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
    const query = bpmQuery(new URL(req.url, "http://localhost").searchParams.get("q"));
    if (!query) return sendJson(res, 400, { error: "Give the song a title first." });
    sendJson(res, 200, { query, results: await findBpm(query) });
  }

  async function serveStatic(req, res) {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`);
    if ((file !== root && !file.startsWith(root + sep)) || file.slice(root.length).split(sep).some(part => part.startsWith("."))) {
      res.writeHead(404).end("Not found");
      return;
    }
    try {
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      const body = await readFile(file);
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
