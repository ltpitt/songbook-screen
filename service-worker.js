// Bump this version whenever deploying a changed shell or service worker.
const CACHE_VERSION = 'v81';
const SCOPE = new URL(self.registration.scope);
const CACHE_PREFIX = `songbook-shell:${encodeURIComponent(SCOPE.href)}:`;
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;
// Asset names are pinned to pdfjs-dist 6.5.438; update them with the dependency.
const PDF_FOXIT_FONTS = `
  FoxitDingbats FoxitFixed FoxitFixedBold FoxitFixedBoldItalic FoxitFixedItalic FoxitSerif
  FoxitSerifBold FoxitSerifBoldItalic FoxitSerifItalic FoxitSymbol
`.trim().split(/\s+/);
const PDF_LIBERATION_FONTS = `
  LiberationSans-Bold LiberationSans-BoldItalic LiberationSans-Italic LiberationSans-Regular
`.trim().split(/\s+/);
const PDF_CMAPS = `
  78-EUC-H 78-EUC-V 78-H 78-RKSJ-H 78-RKSJ-V 78-V
  78ms-RKSJ-H 78ms-RKSJ-V 83pv-RKSJ-H 90ms-RKSJ-H 90ms-RKSJ-V 90msp-RKSJ-H
  90msp-RKSJ-V 90pv-RKSJ-H 90pv-RKSJ-V Add-H Add-RKSJ-H Add-RKSJ-V
  Add-V Adobe-CNS1-0 Adobe-CNS1-1 Adobe-CNS1-2 Adobe-CNS1-3 Adobe-CNS1-4
  Adobe-CNS1-5 Adobe-CNS1-6 Adobe-CNS1-UCS2 Adobe-GB1-0 Adobe-GB1-1 Adobe-GB1-2
  Adobe-GB1-3 Adobe-GB1-4 Adobe-GB1-5 Adobe-GB1-UCS2 Adobe-Japan1-0 Adobe-Japan1-1
  Adobe-Japan1-2 Adobe-Japan1-3 Adobe-Japan1-4 Adobe-Japan1-5 Adobe-Japan1-6 Adobe-Japan1-UCS2
  Adobe-Korea1-0 Adobe-Korea1-1 Adobe-Korea1-2 Adobe-Korea1-UCS2 B5-H B5-V
  B5pc-H B5pc-V CNS-EUC-H CNS-EUC-V CNS1-H CNS1-V
  CNS2-H CNS2-V ETHK-B5-H ETHK-B5-V ETen-B5-H ETen-B5-V
  ETenms-B5-H ETenms-B5-V EUC-H EUC-V Ext-H Ext-RKSJ-H
  Ext-RKSJ-V Ext-V GB-EUC-H GB-EUC-V GB-H GB-V
  GBK-EUC-H GBK-EUC-V GBK2K-H GBK2K-V GBKp-EUC-H GBKp-EUC-V
  GBT-EUC-H GBT-EUC-V GBT-H GBT-V GBTpc-EUC-H GBTpc-EUC-V
  GBpc-EUC-H GBpc-EUC-V H HKdla-B5-H HKdla-B5-V HKdlb-B5-H
  HKdlb-B5-V HKgccs-B5-H HKgccs-B5-V HKm314-B5-H HKm314-B5-V HKm471-B5-H
  HKm471-B5-V HKscs-B5-H HKscs-B5-V Hankaku Hiragana KSC-EUC-H
  KSC-EUC-V KSC-H KSC-Johab-H KSC-Johab-V KSC-V KSCms-UHC-H
  KSCms-UHC-HW-H KSCms-UHC-HW-V KSCms-UHC-V KSCpc-EUC-H KSCpc-EUC-V Katakana
  NWP-H NWP-V RKSJ-H RKSJ-V Roman UniCNS-UCS2-H
  UniCNS-UCS2-V UniCNS-UTF16-H UniCNS-UTF16-V UniCNS-UTF32-H UniCNS-UTF32-V UniCNS-UTF8-H
  UniCNS-UTF8-V UniGB-UCS2-H UniGB-UCS2-V UniGB-UTF16-H UniGB-UTF16-V UniGB-UTF32-H
  UniGB-UTF32-V UniGB-UTF8-H UniGB-UTF8-V UniJIS-UCS2-H UniJIS-UCS2-HW-H UniJIS-UCS2-HW-V
  UniJIS-UCS2-V UniJIS-UTF16-H UniJIS-UTF16-V UniJIS-UTF32-H UniJIS-UTF32-V UniJIS-UTF8-H
  UniJIS-UTF8-V UniJIS2004-UTF16-H UniJIS2004-UTF16-V UniJIS2004-UTF32-H UniJIS2004-UTF32-V UniJIS2004-UTF8-H
  UniJIS2004-UTF8-V UniJISPro-UCS2-HW-V UniJISPro-UCS2-V UniJISPro-UTF8-V UniJISX0213-UTF32-H UniJISX0213-UTF32-V
  UniJISX02132004-UTF32-H UniJISX02132004-UTF32-V UniKS-UCS2-H UniKS-UCS2-V UniKS-UTF16-H UniKS-UTF16-V
  UniKS-UTF32-H UniKS-UTF32-V UniKS-UTF8-H UniKS-UTF8-V V WP-Symbol
`.trim().split(/\s+/);
const SHELL_PATHS = [
  'index.html',
  'styles.css',
  'app.js',
  'chords.js',
  'tuner.js',
  'sync.js',
  'drive.js',
  'pdf-import.js',
  'fonts/JetBrainsMono-Regular.woff2',
  'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  ...PDF_FOXIT_FONTS.map((name) => `node_modules/pdfjs-dist/standard_fonts/${name}.pfb`),
  ...PDF_LIBERATION_FONTS.map((name) => `node_modules/pdfjs-dist/standard_fonts/${name}.ttf`),
  ...PDF_CMAPS.map((name) => `node_modules/pdfjs-dist/cmaps/${name}.bcmap`),
  'node_modules/@tombatossals/chords-db/lib/guitar.json',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
];
const SHELL_URLS = SHELL_PATHS.map((path) => new URL(path, SCOPE).href);
const SHELL_URL_SET = new Set(SHELL_URLS);
const INDEX_URL = SHELL_URLS[0];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // addAll updates the cache as a batch; a missing shell file fails installation.
    await cache.addAll(SHELL_URLS.map((url) => new Request(url, {
      cache: 'reload',
      redirect: 'error',
    })));
    // A first install starts serving at once. An update waits here until an open app
    // says it is safe (see the message handler) or until every window has closed, so a
    // page never runs old scripts against the new cache.
    if (await servesEarlyApp()) await self.skipWaiting();
  })());
});

// Apps from before updates waited never say it is safe: they expect an update to take
// over as soon as it is installed, and then reload by themselves. Left waiting, it would
// only reach them once every window had closed. They are known by their cached script,
// which does not send the message.
async function servesEarlyApp() {
  try {
    for (const name of await caches.keys()) {
      if (!name.startsWith(CACHE_PREFIX) || name === CACHE_NAME) continue;
      const script = await (await caches.open(name)).match(new URL('app.js', SCOPE).href);
      if (script && !(await script.text()).includes('postMessage("activate")')) return true;
    }
  } catch {
    // Without storage to look in, the update waits as usual.
  }
  return false;
}

self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== SCOPE.origin) return;

  let cacheKey = url.href;
  if (request.mode === 'navigate' &&
      (url.pathname === SCOPE.pathname || url.pathname === new URL(INDEX_URL).pathname)) {
    cacheKey = INDEX_URL;
  } else if (url.search) {
    return;
  }
  if (!SHELL_URL_SET.has(cacheKey)) return;

  event.respondWith((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      const response = await cache.match(cacheKey);
      if (response) return response;
    } catch {
      // The network may still work if storage is unavailable or has been evicted.
    }
    return fetch(request);
  })());
});
