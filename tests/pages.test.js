import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { buildPages } from "../build-pages.mjs";
import { CHORDS_URL } from "../chords.js";
import { createSongbookServer } from "../server.mjs";

let directory, output, server, origin, source;
const scope = "https://ltpitt.github.io/songbook-screen/";

function worker(code = source, { caches = {}, fetch = globalThis.fetch, skipWaiting = async () => {} } = {}) {
  const events = {};
  const context = {
    URL, Request, caches, fetch,
    self: {
      registration: { scope },
      addEventListener: (name, handler) => { events[name] = handler; },
      skipWaiting,
      clients: { claim: async () => {} },
    },
  };
  runInNewContext(code, context);
  return { events, urls: Array.from(runInNewContext("SHELL_URLS", context)) };
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "songbook-pages-"));
  output = pathToFileURL(join(directory, "songbook-screen") + "/");
  await buildPages(output);
  source = await readFile(new URL("service-worker.js", output), "utf8");
  server = createSongbookServer({ root: directory, publicFiles: ["songbook-screen"] });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("Pages bundle serves every precached asset under the project subdirectory", async () => {
  const { events, urls } = worker(undefined, { caches: { open: async () => ({
    addAll: async requests => {
      await Promise.all(requests.map(async request => {
        const url = new URL(request.url);
        assert.ok(url.href.startsWith(scope));
        const response = await fetch(origin + url.pathname);
        assert.equal(response.status, 200, url.pathname);
        if (url.pathname.endsWith(".mjs")) assert.match(response.headers.get("content-type"), /javascript/);
      }));
    },
  }) } });
  let pending;
  events.install({ waitUntil: promise => { pending = promise; } });
  await pending;
  assert.ok(urls.some(url => url.endsWith("/legacy/build/pdf.worker.min.mjs")));
  // Chord diagrams work offline only if the app's fingerings file is one of the cached ones.
  assert.ok(urls.includes(scope + CHORDS_URL));
  // Every script the app loads must be cached too, or it would not start offline.
  const scripts = [...(await readFile(new URL("app.js", output), "utf8")).matchAll(/(?:from|import\()\s*"\.\/([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(scripts.sort(), ["chords.js", "drive.js", "pdf-import.js", "sync.js", "tuner.js"]);
  for (const script of scripts) assert.ok(urls.includes(scope + script), script);
  const deployedCmaps = (await readdir(new URL("node_modules/pdfjs-dist/cmaps/", output))).filter(name => name.endsWith(".bcmap"));
  for (const name of deployedCmaps) assert.ok(urls.includes(scope + "node_modules/pdfjs-dist/cmaps/" + name), name);
  const deployedFonts = (await readdir(new URL("node_modules/pdfjs-dist/standard_fonts/", output))).filter(name => /\.(pfb|ttf)$/.test(name));
  for (const name of deployedFonts) assert.ok(urls.includes(scope + "node_modules/pdfjs-dist/standard_fonts/" + name), name);
  const index = await readFile(new URL("index.html", output), "utf8");
  assert.match(index, /data-hosting="static"/);
  // The page names the same version as version.json, so the app knows which one it runs.
  const { version } = JSON.parse(await readFile(new URL("version.json", output), "utf8"));
  assert.ok(index.includes(`data-version="${version}"`));
  assert.match(index, /rel="apple-touch-icon" href="icons\/icon-192.png"/);
  const manifest = JSON.parse(await readFile(new URL("manifest.webmanifest", output)));
  assert.equal(new URL(manifest.start_url, scope).href, scope);
  assert.equal(new URL(manifest.scope, scope).href, scope);
  assert.equal(manifest.display, "standalone");
  for (const icon of manifest.icons) assert.equal((await fetch(origin + new URL(icon.src, scope).pathname)).status, 200);
  for (const excluded of ["server.mjs", "app.test.js", "package.json", ".git/config"]) {
    assert.equal((await fetch(`${origin}/songbook-screen/${excluded}`)).status, 404);
  }
});

test("offline navigation and PDF dependencies use the shell; documents and APIs are not intercepted", async () => {
  const seen = [];
  const { events, urls } = worker(undefined, {
    caches: { open: async () => ({ match: async key => { seen.push(key); return new Response("cached"); } }) },
    fetch: () => { throw new Error("Offline"); },
  });
  for (const url of [scope, scope + "?launch=home", ...urls]) {
    let response;
    events.fetch({
      request: { url, method: "GET", mode: url.startsWith(scope + "?") || url === scope ? "navigate" : "cors" },
      respondWith: promise => { response = promise; },
    });
    assert.equal(await (await response).text(), "cached", url);
  }
  assert.equal(seen[0], scope + "index.html");
  for (const url of [scope + "private.pdf", scope + "api/status", scope + "app.js?other=1", "https://example.com/app.js", "https://ltpitt.github.io/other/"]) {
    events.fetch({ request: { url, method: "GET", mode: "cors" }, respondWith: () => assert.fail(url) });
  }
  events.fetch({ request: { url: scope + "api/download", method: "POST" }, respondWith: () => assert.fail("POST") });
});

test("failed precaching does not skip waiting; updates only delete this app's old caches", async () => {
  const deleted = [];
  let skippedWaiting = false;
  let pending;
  const prefix = `songbook-shell:${encodeURIComponent(scope)}:`;
  const cacheName = source.match(/const CACHE_VERSION = '([^']+)'/)[1];
  const { events } = worker(undefined, { skipWaiting: async () => { skippedWaiting = true; }, caches: {
    open: async () => ({ addAll: async () => { throw new Error("Missing asset"); } }),
    keys: async () => [prefix + "old", prefix + cacheName, "songbook-shell:another-app:v1", "user-documents"],
    delete: async name => { deleted.push(name); },
  } });
  events.install({ waitUntil: promise => { pending = promise; } });
  await assert.rejects(pending, /Missing asset/);
  assert.equal(skippedWaiting, false);
  events.activate({ waitUntil: promise => { pending = promise; } });
  await pending;
  assert.deepEqual(deleted, [prefix + "old"]);
});

// Installs the worker as an update to an app whose cached script is `app`.
async function update(app) {
  let skippedWaiting = false, pending;
  const prefix = `songbook-shell:${encodeURIComponent(scope)}:`;
  const { events } = worker(undefined, {
    skipWaiting: async () => { skippedWaiting = true; },
    caches: {
      keys: async () => [prefix + "earlier", "user-documents"],
      open: async name => name === prefix + "earlier"
        ? { match: async url => url === scope + "app.js" ? new Response(app) : undefined }
        : { addAll: async () => {} },
    },
  });
  events.install({ waitUntil: promise => { pending = promise; } });
  await pending;
  return { events, skipped: () => skippedWaiting };
}

test("an update is cached in full, then waits for the app's go-ahead to take over", async () => {
  const { events, skipped } = await update(await readFile(new URL("app.js", output), "utf8"));
  assert.equal(skipped(), false);
  events.message({ data: "something else" });
  assert.equal(skipped(), false);
  events.message({ data: "activate" });
  assert.equal(skipped(), true);
});

test("an update takes over at once from an app too old to give the go-ahead", async () => {
  // Before updates waited, the app only reloaded once the new version had taken over.
  const old = 'navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) location.reload(); });';
  assert.equal((await update(old)).skipped(), true);
});

test("a first install, or one that cannot read the earlier version, does not take over by itself", async () => {
  for (const caches of [{ keys: async () => [], open: async () => ({ addAll: async () => {} }) },
    { keys: async () => { throw new Error("Storage unavailable"); }, open: async () => ({ addAll: async () => {} }) }]) {
    let skippedWaiting = false, pending;
    const { events } = worker(undefined, { skipWaiting: async () => { skippedWaiting = true; }, caches });
    events.install({ waitUntil: promise => { pending = promise; } });
    await pending;
    assert.equal(skippedWaiting, false);
  }
});

test("builds are reproducible and release identity is included", async () => {
  const other = pathToFileURL(join(directory, "second-build") + "/");
  await buildPages(other);
  assert.equal(await readFile(new URL("service-worker.js", other), "utf8"), source);
  const version = JSON.parse(await readFile(new URL("version.json", output), "utf8"));
  assert.ok(version.version);
  assert.match(version.commit, /^[a-f0-9]{40}$/);
});
