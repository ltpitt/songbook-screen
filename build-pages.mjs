import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = new URL("./", import.meta.url);
const DIST = new URL("dist/", ROOT);
const FILES = [
  "index.html", "styles.css", "app.js", "pdf-import.js", "manifest.webmanifest",
  "icons", "fonts",
  "node_modules/pdfjs-dist/build/pdf.mjs",
  "node_modules/pdfjs-dist/build/pdf.worker.mjs",
  "node_modules/pdfjs-dist/standard_fonts",
  "node_modules/pdfjs-dist/cmaps",
  "node_modules/pdfjs-dist/LICENSE",
];

export async function buildPages(destination) {
  await mkdir(destination, { recursive: true });
  for (const path of FILES) {
    const target = new URL(path, destination);
    await mkdir(new URL("./", target), { recursive: true });
    await cp(new URL(path, ROOT), target, { recursive: true });
  }
  const index = new URL("index.html", destination);
  await writeFile(index, (await readFile(index, "utf8"))
    .replace('<html lang="en">', '<html lang="en" data-hosting="static">'));
  await writeFile(new URL(".nojekyll", destination), "");
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  await writeFile(new URL("version.json", destination), JSON.stringify({
    version: git("describe", "--tags", "--match", "v[0-9]*", "--always"),
    commit: git("rev-parse", "HEAD"),
  }, null, 2) + "\n");

  const hash = createHash("sha256");
  async function hashDirectory(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
      if (entry.isDirectory()) await hashDirectory(url);
      else hash.update(url.href.slice(destination.href.length)).update("\0").update(await readFile(url));
    }
  }
  await hashDirectory(destination);
  const worker = await readFile(new URL("service-worker.js", ROOT), "utf8");
  hash.update(worker);
  await writeFile(new URL("service-worker.js", destination), worker.replace(
    /const CACHE_VERSION = '[^']+';/,
    `const CACHE_VERSION = '${hash.digest("hex").slice(0, 20)}';`,
  ));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await rm(DIST, { recursive: true, force: true });
  await buildPages(DIST);
  console.log("GitHub Pages bundle ready in dist/");
}
