import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { bpmQuery, createSongbookServer, parseSongBpm, parseUgpdfLine } from "../server.mjs";

let directory, server, base, pdfServer, pdfBase;

// Fake CLI: echoes its arguments into the output file. "missing" fails for good; "flaky" fails once, then works.
// TEXT_CAPABLE advertises --format in --help (like ugpdf 1.1+); the plain fake only does PDF (ugpdf 1.0).
const fakeUgpdf = textCapable => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") process.exit(0);
if (args[0] === "--help") { console.log(${JSON.stringify("Options: -o, --output PATH")}${textCapable ? ' + "  -f, --format [pdf|text]"' : ""}); process.exit(0); }
const useText = args.includes("--format");
if (useText !== ${textCapable}) { console.log("✗ Unexpected --format flag"); process.exit(2); }
const query = args.at(-1);
console.log("🔍 Searching: " + query);
if (query.includes("missing")) { console.log("✗ No results found."); process.exit(1); }
console.log("✓ Selected: Oasis – Wonderwall (ver 3)");
console.log("  Type: Chords  Rating: ★5.0  Votes: 12.7K");
console.log(useText ? "📄 Fetching text..." : "🖨️  Generating PDF...");
const marker = __dirname + "/flaky-ran";
if (query.includes("flaky") && !fs.existsSync(marker)) {
  fs.writeFileSync(marker, "");
  console.log(useText ? "✗ Text fetch failed: Timeout 30000ms exceeded" : "✗ PDF generation failed: Timeout 30000ms exceeded");
  process.exit(1);
}
fs.writeFileSync(args[args.indexOf("-o") + 1], (useText ? "TEXT " : "%PDF ") + JSON.stringify(args));
`;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "songbook-test-"));
  const ugpdf = join(directory, "ugpdf");
  await writeFile(ugpdf, fakeUgpdf(true));
  await chmod(ugpdf, 0o755);
  const pdfOnly = join(directory, "ugpdf-pdf-only");
  await writeFile(pdfOnly, fakeUgpdf(false));
  await chmod(pdfOnly, 0o755);
  await writeFile(join(directory, "index.html"), "home");
  await writeFile(join(directory, ".secret"), "hidden");
  server = createSongbookServer({ root: directory, ugpdf });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  pdfServer = createSongbookServer({ root: directory, ugpdf: pdfOnly });
  await new Promise(resolve => pdfServer.listen(0, "127.0.0.1", resolve));
  pdfBase = `http://127.0.0.1:${pdfServer.address().port}`;
});

after(async () => {
  server.close();
  pdfServer.close();
  await rm(directory, { recursive: true, force: true });
});

async function download(body, origin = base) {
  const response = await fetch(`${origin}/api/download`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) return { status: response.status };
  const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  return { status: response.status, events, last: events.at(-1) };
}

test("download streams progress, then the song text and title, passing the query as one argument", async () => {
  const { events, last } = await download({ query: "-o wonderwall", type: "Chords" });
  assert.deepEqual(events.slice(0, -1).map(event => event.step), ["search", "selected", "details", "generate"]);
  assert.equal(last.type, "done");
  assert.equal(last.title, "Oasis – Wonderwall (ver 3)");
  const args = JSON.parse(last.text.slice(5));
  assert.deepEqual(args.slice(2), ["--format", "text", "-t", "Chords", "--", "-o wonderwall"]);
});

test("download falls back to PDF when ugpdf has no text mode", async () => {
  const { last } = await download({ query: "old school" }, pdfBase);
  assert.equal(last.type, "done");
  assert.equal(last.text, undefined);
  const args = JSON.parse(Buffer.from(last.pdf, "base64").toString().slice(5));
  assert.deepEqual(args.slice(2), ["--", "old school"]);
});

test("download retries when Ultimate Guitar fails to produce the song", async () => {
  const { events, last } = await download({ query: "flaky song" });
  assert.deepEqual(events.find(event => event.step === "retry"),
    { type: "progress", step: "retry", attempt: 2, attempts: 3, reason: "Text fetch failed: Timeout 30000ms exceeded" });
  assert.equal(last.type, "done");
});

test("download reports a final failure without retrying and rejects invalid requests", async () => {
  const { events, last } = await download({ query: "missing song" });
  assert.deepEqual(last, { type: "error", error: "No results found." });
  assert.equal(events.filter(event => event.step === "search").length, 1);
  assert.equal((await download({ query: " " })).status, 400);
  assert.equal((await download({ query: "x", type: "Guitar Pro; rm" })).status, 400);
  const notJson = await fetch(`${base}/api/download`, { method: "POST", body: "query=x" });
  assert.equal(notJson.status, 415);
});

test("status reports ugpdf and static files exclude dotfiles", async () => {
  assert.deepEqual(await (await fetch(`${base}/api/status`)).json(), { ugpdf: true });
  assert.equal(await (await fetch(`${base}/`)).text(), "home");
  assert.equal((await fetch(`${base}/.secret`)).status, 404);
  assert.equal((await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`)).status, 404);
});

test("ugpdf progress parsing drops the official badge", () => {
  assert.deepEqual(parseUgpdfLine("✓ Selected: A – B (official)"), { type: "progress", step: "selected", title: "A – B" });
});

const songBpmHtml = `<a class="x" href="/@the-beatles/hey-jude"> <div><p class="a"> The Beatles </p> <p class="b"> Hey Jude </p></div>
  <div><span class="t">Key</span> <span>F</span></div> <div><span class="t">BPM</span> <span class="v"> 74 </span></div> </a>
  <a href="/@guns-n-roses/knockin"><p>Guns N&#39; Roses</p><p>Knockin&#39; On Heaven&#39;s Door</p><span>BPM</span> <span>132</span></a>
  <a href="/about">BPM <span>1</span></a>`;

test("SongBPM results are parsed from the search page and titles are cleaned for searching", () => {
  assert.deepEqual(parseSongBpm(songBpmHtml), [
    { source: "SongBPM", artist: "The Beatles", title: "Hey Jude", bpm: 74 },
    { source: "SongBPM", artist: "Guns N' Roses", title: "Knockin' On Heaven's Door", bpm: 132 },
  ]);
  assert.equal(bpmQuery("Oasis – Wonderwall (ver 3)"), "Oasis Wonderwall");
});

test("BPM lookup merges both sources, skips unknown tempos and survives a failing source", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push([url, options.body]);
    if (url.startsWith("https://songbpm.com")) return new Response(songBpmHtml);
    if (url.includes("/search?")) return Response.json({ data: [{ id: 1 }, { id: 2 }] });
    if (url.endsWith("/track/1")) return Response.json({ title: "Hey Jude", artist: { name: "The Beatles" }, bpm: 147.66 });
    return Response.json({ title: "Unknown", artist: { name: "X" }, bpm: 0 });
  };
  const bpmServer = createSongbookServer({ root: directory, fetch: fakeFetch });
  await new Promise(resolve => bpmServer.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${bpmServer.address().port}/api/bpm`;
  try {
    const data = await (await fetch(`${url}?q=${encodeURIComponent("Hey Jude (ver 2)")}`)).json();
    assert.equal(data.query, "Hey Jude");
    assert.deepEqual(data.results.map(result => [result.source, result.bpm]), [["SongBPM", 74], ["SongBPM", 132], ["Deezer", 148]]);
    assert.equal(calls[0][1], "query=Hey+Jude");
    assert.equal((await fetch(url)).status, 400);
  } finally { bpmServer.close(); }

  const broken = createSongbookServer({ root: directory, fetch: async url => {
    if (url.startsWith("https://songbpm.com")) throw new Error("offline");
    return Response.json({ data: [] });
  } });
  await new Promise(resolve => broken.listen(0, "127.0.0.1", resolve));
  try {
    const data = await (await fetch(`http://127.0.0.1:${broken.address().port}/api/bpm?q=x`)).json();
    assert.deepEqual(data.results, []);
  } finally { broken.close(); }
});
