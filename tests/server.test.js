import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createSongbookServer, parseUgpdfLine } from "../server.mjs";

let directory, server, base;

// Fake CLI: echoes its arguments into the PDF. "missing" fails for good; "flaky" fails once, then works.
const FAKE_UGPDF = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") process.exit(0);
const query = args.at(-1);
console.log("🔍 Searching: " + query);
if (query.includes("missing")) { console.log("✗ No results found."); process.exit(1); }
console.log("✓ Selected: Oasis – Wonderwall (ver 3)");
console.log("  Type: Chords  Rating: ★5.0  Votes: 12.7K");
console.log("🖨️  Generating PDF...");
const marker = __dirname + "/flaky-ran";
if (query.includes("flaky") && !fs.existsSync(marker)) {
  fs.writeFileSync(marker, "");
  console.log("✗ PDF generation failed: Timeout 30000ms exceeded");
  process.exit(1);
}
fs.writeFileSync(args[args.indexOf("-o") + 1], "%PDF " + JSON.stringify(args));
`;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "songbook-test-"));
  const ugpdf = join(directory, "ugpdf");
  await writeFile(ugpdf, FAKE_UGPDF);
  await chmod(ugpdf, 0o755);
  await writeFile(join(directory, "index.html"), "home");
  await writeFile(join(directory, ".secret"), "hidden");
  server = createSongbookServer({ root: directory, ugpdf });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(directory, { recursive: true, force: true });
});

async function download(body) {
  const response = await fetch(`${base}/api/download`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) return { status: response.status };
  const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  return { status: response.status, events, last: events.at(-1) };
}

test("download streams progress, then the PDF and title, passing the query as one argument", async () => {
  const { events, last } = await download({ query: "-o wonderwall", type: "Chords" });
  assert.deepEqual(events.slice(0, -1).map(event => event.step), ["search", "selected", "details", "generate"]);
  assert.equal(last.type, "done");
  assert.equal(last.title, "Oasis – Wonderwall (ver 3)");
  const args = JSON.parse(Buffer.from(last.pdf, "base64").toString().slice(5));
  assert.deepEqual(args.slice(2), ["-t", "Chords", "--", "-o wonderwall"]);
});

test("download retries when Ultimate Guitar fails to produce the PDF", async () => {
  const { events, last } = await download({ query: "flaky song" });
  assert.deepEqual(events.find(event => event.step === "retry"),
    { type: "progress", step: "retry", attempt: 2, attempts: 3, reason: "PDF generation failed: Timeout 30000ms exceeded" });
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
