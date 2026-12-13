# Songbook Screen

An offline-friendly reader that fits songs and chords onto the screen when it
can, and scrolls them at your chosen speed when it can't.

## Run locally

You need Node.js 20 or newer.

```sh
make install   # once: npm ci
make start     # start (or restart) the server in the background
```

`make help` lists the rest: `lan`, `stop`, `restart`, `status`, `logs`, `open`
and `test`. Set `PORT` for a different port (e.g. `make start PORT=9000`). If
you prefer npm directly, `npm ci` and `npm start` run the server in the
foreground.

Open <http://localhost:8000/>. Visit once while the server is running and wait
for **Ready for offline use** before going offline. A service worker caches the app
and PDF reader; a browser that supports installation can also install it as an
app.

## Use it from a phone or tablet

`make lan` starts the server for your whole network and prints an
`http://<your-ip>:8000/` address to open on any device on the same Wi-Fi.
Everything works there while connected — each device keeps its own library.
Two caveats: anyone on your network can reach the app, and service workers
require HTTPS or localhost, so installing it as an app or using it offline on
another device needs HTTPS in front (the Mac running `make start` keeps full
offline support).

## Download a song

The app opens on your library: pick a song to read it full screen, or use the
search box to filter. Choose **Add song** to download, import, or paste a new
one; **‹ Library** (or Escape) takes you back. Every view has its own address
(`#/`, `#/sets`, `#/add`, `#/song/<id>`, `#/set/<id>`, `#/set/<id>/<n>`), so
you can bookmark a song or a setlist and the browser's back button works.

When the app is served by `npm start` and
[ugpdf](https://github.com/ltpitt/ultimateguitar-tab-to-pdf) is installed, the
Add song screen shows a **Download from Ultimate Guitar** box. Type a search
such as `wonderwall oasis`, optionally pick a tab type, and choose
**Download**. The
server runs `ugpdf`, which fetches the song as plain text (with ugpdf 1.1+;
older versions produce a PDF that the app converts back to text). The song
opens in the reader and is saved to
your library, so it's there next time without downloading again (your library
lives in the browser's storage on this device, also offline). A progress panel
shows each step as it happens: searching,
the tab that was picked, and getting the song. You can cancel at any
point. Downloads take about 10–20 seconds. When Ultimate Guitar doesn't
respond, the server retries on its own, up to three attempts in total.

If `ugpdf` is not on `PATH`, point the server at it:

```sh
UGPDF=/path/to/ugpdf/.venv/bin/ugpdf npm start
```

The download box is hidden when the app is served by another web server or
used offline.

## Read a song

1. On the Add song screen, import a PDF from [ultimateguitar-tab-to-pdf](https://github.com/ltpitt/ultimateguitar-tab-to-pdf),
   a UTF-8 `.txt` file, or a supported `.json` file. You can also paste or edit
   song text directly.
2. Check the text and spacing, then save it to the library if you want to keep
   it. Pick the song from the library to read it full screen; **Edit song**
   brings it back into the editor.
3. Set the minimum text size. The reader tries larger sizes and columns first;
   if the song cannot fit at that minimum, it switches to a scrollable view.
   There, long lines wrap to the screen — chord lines break together with
   their lyrics so chords stay above the right words — while guitar tab lines
   (`e|--3--|`) are never wrapped and may need horizontal scrolling. Songs are
   shown in [JetBrains Mono](https://www.jetbrains.com/lp/mono/) (bundled, SIL
   OFL licensed — see `fonts/OFL.txt`).
4. Start or pause automatic scrolling. Set **Scroll the song in** to roughly
   the song's length (−/+ step by 15 seconds, hold to repeat); the page then
   scrolls top to bottom in exactly that time, on any device at any text
   size, and each song remembers its own setting. With the reading
   area focused, Space starts or pauses scrolling and R resets it.
5. Use the metronome button in the reading controls (it shows the song's
   tempo) to open the metronome. Set the BPM with −/+ (hold to repeat),
   type it, or tap **Tap** along with the song. Pick 4/4, 3/4 or 6/8 (in 6/8
   the BPM counts dotted quarters, clicked as three eighths). The first beat
   of each bar is accented, and a dot on the button flashes in time, so you
   can follow it with the sound off. Each song remembers its tempo and time
   signature. With **Count in one bar before scrolling** on, starting the
   scroll first plays a bar of clicks and the play button counts the beats.
   M starts or stops the metronome. It stops when you leave the song or
   switch to another app.

   When the app is served by `npm start`, **Find BPM online** looks the song
   title up on [SongBPM](https://songbpm.com) and [Deezer](https://www.deezer.com),
   two free sources that need no account. Pick the closest match; online
   tempos are sometimes double or half the felt tempo, so each result has ½
   and ×2 buttons. If nothing is found, tap along or type the BPM instead.

## Play a setlist

Switch the library to **Setlists** and choose **New setlist** to line up songs
for a gig or rehearsal. Name it, add songs from your library (the same song can
appear more than once), reorder them with ↑ and ↓, and take them out with ×.
A setlist only points at your library songs, so editing a song updates it
everywhere, and deleting a song from the library also takes it out of its
setlists.

**Play setlist** (or picking any song in it) opens the reader with **‹ ›**
buttons and the position and next song ("2 / 12 · Next: Wonderwall"). The
arrow keys or Page Up/Page Down move between songs too, so a Bluetooth page-turner
pedal works hands-free. Changing songs pauses scrolling; start the next one
when you're ready. **‹ Setlist** or Escape takes you back to the list.

PDF import extracts text, not the original page layout. Chord placement,
columns, graphics and reading order may need manual correction. PDFs containing
only images need OCR first; if a page has no extractable text the app warns you
to check the original.

The draft, settings, and your saved songs are stored in the browser on this
device. They are not synced, and clearing browser data can remove them — so
use the **⋯ menu** on the library screen to **back up** everything to a single
JSON file (`songbook-screen/backup/v1`, titles, text and per-song scroll
durations, tempos and time signatures preserved exactly, plus your setlists) and
**restore** it on any device or browser. Restoring merges: it adds songs and
setlists, reuses songs you already have, skips exact duplicates, and never
deletes anything. The menu reminds you when
a backup is overdue, and the app asks the browser to protect its storage from
eviction. Imported files are not uploaded or cached by the app.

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
