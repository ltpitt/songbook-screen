# Songbook Screen

An offline-friendly reader that fits songs and chords onto the screen when it
can, and scrolls them at your chosen speed when it can't.

## Run locally

You need Node.js 20 or newer and Python 3.

```sh
npm ci
python3 -m http.server 8000 --bind 127.0.0.1
```

Open <http://localhost:8000/>. Visit once while the server is running and wait
for **Ready for offline use** before going offline. A service worker caches the app
and PDF reader; a browser that supports installation can also install it as an
app. Service workers require HTTPS or localhost. To use it on a separate
phone or tablet, serve it over HTTPS and include the installed
`node_modules/pdfjs-dist` assets; localhost on a phone is the phone itself.

## Read a song

1. Import a PDF from [ultimateguitar-tab-to-pdf](https://github.com/ltpitt/ultimateguitar-tab-to-pdf),
   a UTF-8 `.txt` file, or a supported `.json` file. You can also paste or edit
   song text directly.
2. Check the text and spacing, then save it to the library if you want to keep
   it. Choose **Close editor** for a larger reading area.
3. Set the minimum text size. The reader tries larger sizes and columns first;
   if the song cannot fit at that minimum, it switches to a scrollable view.
   Very long lines may need horizontal scrolling.
4. Start or pause automatic scrolling and adjust its speed. With the reading
   area focused, Space starts or pauses scrolling and R resets it.

PDF import extracts text, not the original page layout. Chord placement,
columns, graphics and reading order may need manual correction. PDFs containing
only images need OCR first; if a page has no extractable text the app warns you
to check the original.

The draft, settings, and up to 30 saved songs are stored in the browser on this
device. They are not synced or backed up, and clearing browser data can remove
them. Imported files are not uploaded or cached by the app.

JSON imports use this format:

```json
{
  "format": "songbook-screen/v1",
  "title": "Rehearsal",
  "content": "C    G\nYour own words"
}
```

## Test

```sh
npm test
```

When changing shell files, increment `CACHE_VERSION` in `service-worker.js`.
The PDF.js asset list there is pinned to the dependency version and must be
updated when that dependency changes.
