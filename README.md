# Songbook Screen

An offline-friendly reader that fits songs and chords onto the screen when it
can, and scrolls them at your chosen speed when it can't.

## Open and install

Public application: **<https://ltpitt.github.io/songbook-screen/>**

- **Android (Chrome):** open the link, then use Chrome's menu → **Add to Home
  screen** → **Install** (or the browser's install prompt).
- **iPhone / iPad (Safari):** open the link in Safari, tap **Share** → **Add to
  Home Screen** → **Add**. Leave **Open as Web App** enabled if offered.
- Open the new home-screen icon to use the standalone app, where supported.
  Menu wording varies by browser and OS version.

### Offline use and limitations

While online, open the app and wait for **Ready for offline use**. On iOS,
open it from the home-screen icon while still online and wait there too.
Then try airplane mode and reopen it before relying on it at a gig.
The app shell, song font, chord fingerings and PDF.js reader (including worker,
character maps and standard fonts) are cached together. Saved songs, setlists,
drafts and settings remain on the device; local TXT, JSON and text-based PDF
imports, reading, scrolling, chord diagrams, the tuner, metronome, backup and
restore work offline.

GitHub Pages is static hosting: **Download from Ultimate Guitar**, **Find BPM
online** and the **Find** buttons for song details require the optional local Node server and are not offered on the
public site. You can still import files or paste songs there; the Add song
screen shows a short notice about this (dismiss it with **Got it**). Scanned PDFs
need OCR elsewhere; PDF text layout may need editing. Full-screen and
installation support depend on the browser; iOS uses Add to Home Screen
rather than an Android-style install prompt.

Storage is specific to the device, browser and site, and can be evicted by the
OS or lost when application/browser data is cleared. Private browsing may
not retain it. The public site does not share the library of your localhost
server, and an iOS home-screen app may have separate storage from Safari.
Open **Settings** (☰) and use **Download backup** and **Restore from file…** to
transfer or protect your songs. There is no cloud sync or backend; imported documents are not
uploaded or added to the service-worker cache.

A new deployment downloads completely in the background and then waits. An
open app switches to it and reloads only when you are in the library, a
setlist or Settings, never while a song or the editor is open. Closing every
window of the app also lets the update take over. The browser looks for a new
version when the page loads; an app that stays open looks again whenever it
changes screen or comes back into view, at most once a minute. A copy from
before updates worked this way cannot say when it is safe, so the update
takes it over once downloaded, and that copy reloads by itself when no song
is open. Locally saved data is not cleared. Updates require a connection;
while offline the last cached version keeps working.

After an update the app says which version it now runs, as in "Updated to
version 1.0.0+3 (abc1234)". The bottom of **Settings** always shows the
version, and on a computer so does the footer. A release reads as its number,
such as `1.0.0`; a build after it adds how many changes follow the release
and which commit it is. "edited" marks a local copy with changes that are not
committed. The local server and the Pages build both take the version from
Git.

## GitHub Pages deployment and releases

One-time repository setup:

1. In **Settings → Pages → Build and deployment**, choose **GitHub Actions**
   as the source (not a branch).
2. Ensure GitHub Actions is enabled and repository/organization policies
   allow the actions used by `.github/workflows/pages.yml`.
3. Keep the **github-pages** environment's default deployment rule (the
   `main` branch). Releases and rollbacks also run on `main`, so no tag rule
   is needed. Any required environment approval must still be granted.
4. Merge this configuration into `main`, or run **Actions → Deploy GitHub
   Pages → Run workflow** on `main`. No custom domain or backend is needed.

Every push to `main`, including a merged pull request, runs tests, builds the
static site and deploys it. Pull requests run the same tests before merging,
without deploying. Failed tests or
builds prevent deployment. The build copies only public runtime assets and
licenses, including the pinned PDF.js dependency, into `dist/`; the Node server,
tests and repository files are not published. All runtime URLs remain relative
to `/songbook-screen/`. Inspect `version.json` at the public URL to see the
deployed tag/commit. Untagged main builds use Git's tag-distance/commit identity.
No release or rollback command clears local browser storage.

### Release and rollback shortcuts

Use SemVer: **MAJOR** for breaking changes, **MINOR** for compatible features,
**PATCH** for fixes. With repository push permission:

```sh
make release VERSION=1.0.0   # tag latest origin/main as v1.0.0, push it, deploy it
make rollback VERSION=1.0.0  # manually deploy that existing tag
make deploy VERSION=1.0.0    # same as rollback; also useful to redeploy
```

`release` tags the latest remote `main`, not uncommitted/local work. Tags are
immutable release labels: choose a new version instead of moving a tag.
`release`/`deploy`/`rollback` require [GitHub CLI](https://cli.github.com/) and `gh auth
login`; they queue the workflow from `main` with the selected tag as its source.
Watch it with `gh run list --workflow pages.yml` or the Actions UI. You can
also run the workflow manually on `main` and enter a tag or commit in **ref**.
The selected revision must include the Pages build and tests added here;
older pre-Pages commits cannot be deployed by this workflow.

A rollback replaces the **one** public site, not a separate versioned URL.
Online clients update to it through the same complete-cache mechanism.
The next push to `main` deploys main again. Code rollback does not roll back
user data: future incompatible storage-format changes may require restoring
a compatible backup. Deployment is serialized so active deployments are not
cancelled; GitHub may replace an older pending run with a newer pending run.

## Run locally

You need Node.js 22.13 or newer.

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
The server only hands out the app's own files, never other files in the folder.
Two caveats: anyone on your network can reach the app, and service workers
require HTTPS or localhost, so installing it as an app or using it offline on
another device needs HTTPS in front (the Mac running `make start` keeps full
offline support).

## Download a song

The app opens on your library: pick a song to read it full screen, or use the
search box to filter by title or genre. Choose **Add song** to download, import, or paste a new
one; **‹ Library** (or Escape) takes you back. Every view has its own address
(`#/`, `#/sets`, `#/settings`, `#/add`, `#/song/<id>`, `#/edit/<id>`, `#/set/<id>`, `#/set/<id>/<n>`), so
you can bookmark a song or a setlist and the browser's back button works.

Songs and setlists are listed A–Z (ignoring a leading "The"); songs inside a
setlist keep the order you set. In full screen the song title stays as a small
label in the top-right corner. The library and setlists show any saved genre,
BPM and recording length with each song (for example `Britpop · 87 BPM · 4:18`).

The song editor has optional **Song details**: **Length** (such as `4:18`),
**Genre** and **BPM**. These details are kept when you choose **Save to
library** or **Save changes**. BPM is also the metronome tempo; changing it
directly in the reader still saves immediately. All three travel in backups.
Setlists show estimated music time for songs with a length and count any
entries without one. The estimate excludes breaks, tuning and talking.

When the app is served by `npm start` and
[ugpdf](https://github.com/ltpitt/ultimateguitar-tab-to-pdf) is installed, the
Add song screen shows a **Download from Ultimate Guitar** box. Type a search
such as `wonderwall oasis`, optionally pick a tab type, and choose
**Download**. The
server runs `ugpdf`, which fetches the song as plain text (with ugpdf 1.1+;
older versions produce a PDF that the app converts back to text). The download
opens a draft, not a library entry. Review the song and choose **Save to
library** only if you want to keep it for offline use. If it isn't the right song,
choose **New song** to clear the draft, or search again. Scroll down to preview
it when you're ready. A progress panel shows each step as it happens:
searching, the tab that was picked, and getting the song. You can cancel at any
point. Downloads take about 10–20 seconds. When Ultimate Guitar doesn't
respond, the server retries on its own, up to three attempts in total.

After downloading, the local app looks up any missing song details
online, using the artist and song title (never the song text):

- **Length**: Deezer, SongBPM and MusicBrainz must agree within 5 seconds.
- **Genre**: the artist's most-voted genre on MusicBrainz, or else the album
  genre on Deezer. It describes the artist, so it can be broad.
- **BPM**: SongBPM's tempo for the exact artist and title, or Deezer's if
  SongBPM doesn't list the song or can't be reached. A remastered or album
  version counts as the same song; live versions, demos and mixes don't. A tab
  titled "Song Acoustic" uses the original song's tempo. If neither source has
  it, the field stays blank; pick a tempo under **Find BPM online** in the
  metronome. If the click feels twice as fast or slow, use ½ or ×2 there.

Details that can't be found stay blank and one message lists them; you can
still save the song. Values you already have or type while the lookup runs are
never replaced. On the local app, each empty field has a **Find** button to
retry, which also works for an imported or pasted song with a title like
`Oasis – Wonderwall`. On GitHub Pages, enter details by hand; saved details and
setlist estimates also work offline.

On the local app, **Fill missing details** at the top of the library's **Songs** tab
looks up missing length, genre and BPM for every song. The same button at the
top of a setlist checks only the songs in that setlist.
Both actions show the current song and its position in the batch while a
small activity ring spins. Choose **Cancel** to stop; existing values and
details already found are kept. Unavailable details remain blank. These
lookups need an internet connection and are not available on GitHub Pages.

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
   it. To update a saved song, open it from the library or a setlist and
   choose **Edit song**. Download and import are only available under
   **Add song**. **Save changes** updates the existing entry and returns you
   to the song, at the same setlist position if you opened it from a setlist.
3. Set the minimum text size. Each saved song remembers its own setting; songs
   without one use the existing default. These settings are included in backups.
   The reader tries larger sizes and columns first;
   if the song cannot fit at that minimum, it switches to a scrollable view.
   There, long lines wrap to the screen — chord lines break together with
   their lyrics so chords stay above the right words — while guitar tab lines
   (`e|--3--|`) are never wrapped and may need horizontal scrolling. Songs are
   shown in [JetBrains Mono](https://www.jetbrains.com/lp/mono/) (bundled, SIL
   OFL licensed — see `fonts/OFL.txt`).

   **Transpose** (−/+) moves the chords up or down a semitone at a time, up to
   11 either way. Only lines made of chords change; lyrics, tabs and the saved
   text stay as they are, and chords keep their place over the words. Each
   song remembers its setting, and it travels in backups. A chord line may
   start with a short label such as `Intro:`. Bar lines may touch the chords,
   as in `|Em7  |A Asus4`, and a chord may stand in brackets, as in `(Am)`.
   Words may follow the last bar line, as in `|G  |D  | fade out on D`; they
   are left as they are. A `Tuning:` line is not a chord line, and neither is
   a chord with its fingering spelled out, such as `A  x02220`. Sharps or
   flats follow the key the song lands in, so G moved down two semitones shows
   Bb, not A#. When a capo on frets 1 to 7 would bring the new chords back to
   the original pitch, the control says which fret.

   **Chord diagrams.** Tap or click a chord in the song to see how it is played
   on guitar, or choose **Chords** above the song to see every chord it uses.
   The diagrams are for the chords as shown, so they follow Transpose. Most
   chords have several fingerings: step through them with ‹ and ›. The one
   you leave showing is remembered for that chord on this device; it is not
   part of backups. Opening a diagram pauses scrolling.

   The fingerings come from the bundled
   [chords-db](https://github.com/tombatossals/chords-db) library. The app
   leaves out the few fingerings there that hold a note from outside the
   chord, and works out power chords such as `E5` itself. A chord over a bass
   note that the library lacks, such as `Bb/D`, is shown without the bass
   note, and the diagram says so. A chord the library does not know, such as
   `C7sus2`, has no diagram. **Left-handed** under **Chord diagrams** in
   Settings mirrors every diagram, putting the lowest string on the right.
4. **Page buttons.** Turn on **Page buttons** under **Reading** in Settings
   to get ▼ and ▲ in the bottom corner of the song, on the strumming-hand
   side (the left when **Left-handed** is on). Each turns one screen, keeping
   the last two lines in view, and the page slides so your eye can follow. In
   a setlist, ▼ at the end of a song goes on to the next one and ▲ at the
   start goes back. Page Down and Page Up do the same, with or without the
   buttons. In full screen the buttons fade with the other controls; on a
   touch screen the first tap brings them back. While the song scrolls by
   itself, a page turn jumps ahead and scrolling carries on from there.
5. Start or pause automatic scrolling. **Scroll the song in** initially follows
   the saved song length, or uses 3:00 when no length is available. It follows
   later length changes until you adjust it with −/+; saved scroll times,
   including those from older versions, remain unchanged. Scroll times are
   limited to 0:30–20:00. Adjustments step by 15 seconds (hold to repeat);
   the page then scrolls top to bottom in exactly that time, on any device at any text
   size, and each song remembers its own setting. With the reading
   area focused, Space starts or pauses scrolling and R resets it.
   While a song is open, the app asks the browser to keep the screen on.
   This works in browsers that support it, over HTTPS or on localhost.
6. Use the metronome button in the reading controls (it shows the song's
   tempo) to open the metronome. Set the BPM with −/+ (hold to repeat),
   type it, or tap **Tap** along with the song. Pick 4/4, 3/4 or 6/8 (in 6/8
   the BPM counts dotted quarters, clicked as three eighths). The first beat
   of each bar is accented, and a dot on the button flashes in time, so you
   can follow it with the sound off. Each song remembers its tempo and time
   signature. Enable **Start and stop metronome with scrolling** to start the
   click with scrolling and stop it when you pause or reach the end.
   With **Automatic metronome count-in** on, press **Start
   scrolling** to hear a bar of clicks before the song moves. The play button
   counts the beats, and the metronome keeps playing as the song scrolls.
   Both options are off by default and saved on this device. If only count-in
   is on, pausing scrolling leaves the beat running. M starts or stops the
   metronome manually. It stops when you leave the song or
   switch to another app.

   When the app is served by `npm start`, **Find BPM online** looks the song
   title up on [SongBPM](https://songbpm.com) and [Deezer](https://www.deezer.com),
   two free sources that need no account. Pick the closest match; online
   tempos are sometimes double or half the felt tempo, so each result has ½
   and ×2 buttons. If nothing is found, tap along or type the BPM instead.

## Sync between devices

**Settings → Sync → Connect Google Drive** keeps your songs and setlists the
same on every device you connect with the same Google account: phones,
tablets and computers, Android or iPhone. Each device keeps its whole library
and works offline; a sync merges it with the copy in your Drive, both ways.

- **What is kept where.** One file, "Songbook Screen library.json", in your
  Drive. The app asks only for access to files it made itself, so it cannot
  see anything else in your Drive. Settings, drafts and backups stay on each
  device.
- **When it syncs.** A moment after you change a song or setlist, when the app
  opens or comes back into view, and when you press **Sync** in the top bar.
- **Google's hour.** Without a server of its own, the app gets access from
  Google for about an hour at a time, and renewing it needs a tap: a browser
  only lets a page open Google's window when you press something. When access
  has run out, changes wait and the **Sync** button shows a dot; press it.
- **Changes on two devices.** The newest change to a song wins. If the same
  song was changed on two devices before either synced, the older change is
  replaced; Drive keeps earlier versions of the file for a while under
  **Manage versions**. A song deleted on one device goes from the others,
  unless it was changed there after it was deleted.
- **The first sync on a device** takes in songs and setlists that are
  identical to ones already in Drive, so libraries set up separately are not
  doubled. Songs that differ in any way are both kept.
- **Disconnect this device** stops syncing here and leaves your songs on the
  device and in Drive. To remove the app's access for every device, use your
  Google Account's third-party access page.

Sync needs HTTPS or localhost, so it works on the public site and with
`npm start`, but not on a phone that reaches your computer by its network
address.

### Setting up sync for your copy

Sync needs a Google OAuth client ID, which only the owner of a deployment can
create. It is not secret: it names the app to Google and only works from the
addresses you list.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a
   project, for example "Songbook Screen".
2. Under **APIs & Services → Library**, enable the **Google Drive API**.
3. Under **Google Auth Platform** (the OAuth consent screen), give the app a
   name and support email, choose **External** as the audience, and under
   **Data access** add the scope `https://www.googleapis.com/auth/drive.file`.
   While the app is in **Testing**, add each Google account that may use it
   under **Test users** (up to 100).
4. Under **Clients**, create a client of type **Web application**. Under
   **Authorized JavaScript origins** add `https://ltpitt.github.io` (your
   Pages address, without the path) and `http://localhost:8000`. No redirect
   addresses are needed.
5. Copy the client ID, which ends in `.apps.googleusercontent.com`, into the
   `google-client-id` line near the top of `index.html`, then commit and
   deploy.

To let anyone sign in, publish the app under **Audience**. `drive.file` is
one of Google's non-sensitive scopes, so the full security review does not
apply, though Google may ask to confirm the app's name and home page.

## Tune the guitar

**Tuner** in the top bar opens from any screen.

- **Play a note.** Press a string to hear its note, and again to stop it. The
  tone carries overtones, so the low strings can be heard on small speakers.
- **Listen.** **Listen with the microphone** shows the note the app hears,
  its frequency, and a needle that sits in the middle when the string is in
  tune (within 5 cents). The words say whether to tighten or loosen. A sound
  far from every string is measured against the nearest one, as in "Too low
  for the D string".
- **Tuning.** The strings are E A D G B E. With a song open that names six
  strings on a `Tuning:` line, such as `Tuning: Eb Ab Db Gb Bb Eb`, the tuner
  uses those instead. Named tunings such as "Drop D" are not recognised.

The tuner hears notes from about 60 to 1200 Hz, tuned to A = 440 Hz. The
microphone needs your permission and only works over HTTPS or on localhost,
so not on a phone that reaches the computer by its network address; the
string notes play everywhere. Sound from the microphone is analysed on the
device, is never recorded or sent anywhere, and the microphone is released
when you stop listening, close the tuner or switch away.

## Play a setlist

Switch the library to **Setlists** and choose **New setlist** to line up songs
for a gig or rehearsal. Name it, then choose **Add songs** to open the library
picker. The same song can appear more than once. Choose **Add songs** again
to hide the picker, use ↑ and ↓ to reorder songs, and × to remove them.
A setlist only points at your library songs, so editing a song updates it
everywhere, and deleting a song from the library also takes it out of its
setlists. After you delete a song or a setlist, the message that confirms it
has an **Undo** button for a few seconds; it puts a song back in its place and
in its setlists.

**Play setlist** opens the first song and requests full screen where the browser
supports it. If full screen is unavailable, the reader still opens normally.
Picking a song opens it without requesting full screen. The reader has **‹ ›**
buttons and shows the position and next song ("2 / 12 · Next: Wonderwall"). The
← → arrow keys move between songs too. Page Down and Page Up, which most
Bluetooth page-turner pedals send, first turn the page within a song that
scrolls, then move to the next or previous song, so a pedal works hands-free.
Changing songs pauses scrolling; start the next one when you're ready.
**‹ Setlist** or Escape takes you back to the list.

PDF import extracts text, not the original page layout. Chord placement,
columns, graphics and reading order may need manual correction. PDFs containing
only images need OCR first; if a page has no extractable text the app warns you
to check the original.

The draft, settings, and saved songs are stored in the browser on this device.
With the app open in more than one tab or window, songs and setlists saved in
one appear in the others, and each tab keeps its own unsaved draft.
They are not synced, and clearing browser data can remove them. Open **Settings**
from the **☰** button in the library. **Download backup** exports your saved
songs, song details and reading settings, and setlists as a JSON file
(`songbook-screen/backup/v1`). The settings button shows a dot when a backup
is overdue or the library is close to the browser's storage limit.

Browsers cap how much the app may store, at a few million characters, and the
cap differs between them. The app measures it once per device, and Settings
then shows the share your library fills. From 80% it warns you to download a
backup and remove songs you no longer need, because a full library can no
longer be saved.

**Appearance** in Settings chooses the theme. **Device** follows the light or
dark setting of your phone or computer; **Light** and **Dark** override it on
this device. The dark theme shows light text on a near-black page, for playing
in dim rooms.

- **Restore from file** opens a local copy and works offline.
- **Restore from URL** fetches a direct HTTP(S) link to the backup. Use HTTPS on
  GitHub Pages. The host must allow the browser to read the file (CORS for
  cross-origin links) without signing in. Use a trusted URL; if the host only
  offers a share page, blocks browser access, or the backup is larger than 10 MiB,
  download the JSON and restore it from a file instead.

Both options merge: they add songs and setlists, reuse songs you already have,
skip exact duplicates, and never delete anything. A song you already have
gains the length, genre, tempo, scroll time and text size it lacks from the
backup; details it already has are kept. When a song has the same title as
one of yours but different text, the app asks whether to keep yours, use the
backup's, or keep both. One answer can cover all remaining songs, and closing
the question cancels the restore. The app does not upload
your library, save backup URLs, or cache imported backup files.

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
npm run test:ui
```

`npm test` covers the song layout, chord fingerings, the tuner's hearing,
how sync merges libraries, backups, the server, the service worker and the
Pages build. `npm run test:ui` opens the app in Google Chrome, which must be
installed, and plays through a handful of flows with
[Playwright](https://playwright.dev): adding, editing and deleting songs, two
tabs, setlists, the reader, chord diagrams, the tuner and sync, with Google
and Drive played by stand-ins. It starts its own server on port 8765 and
uses its own empty library, not yours.

The same tests run in the engines behind Safari and Firefox. Download those
once with `npx playwright install webkit firefox`, then run
`npx playwright test --project=webkit --project=firefox`.

When changing shell files, increment `CACHE_VERSION` in `service-worker.js`.
The PDF.js asset list there is pinned to the dependency version and must be
updated when that dependency changes. Pages builds additionally derive their
cache version from the complete bundle contents, preventing forgotten version
bumps from leaving deployed clients on a stale shell.

`npm run build` (or `make build`) creates the static Pages bundle in `dist/`
using Node.js 22.13 or newer, after `npm ci`. Do not commit that generated directory.
The tests also build a temporary bundle and verify every precached asset under
`/songbook-screen/`, offline cache routing, cache cleanup and release metadata.
For browser validation, serve the bundle under that same subdirectory on
localhost or HTTPS. Check the console, wait for offline readiness, disable the
network and reload; try imports, saved songs and scrolling at phone widths.
Browser emulation does not replace testing installation and standalone launch
on real Android and iOS devices.

## License

Songbook Screen is released under the [MIT License](LICENSE). The bundled
PDF.js reader is Apache-2.0 licensed, the chords-db fingerings are MIT
licensed and the JetBrains Mono font is under the SIL Open Font License
(`fonts/OFL.txt`).
