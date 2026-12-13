const FORMAT = "songbook-screen/v1";
const BACKUP_FORMAT = "songbook-screen/backup/v1";
const STORAGE_KEY = "songbook-screen/v1";
const LINE_HEIGHT = 1.35;

const CHORD = /^[A-G](?:#|b|♯|♭)?(?:(?:maj|min|dim|aug|sus|add|m)|\d|[#b+()-])*(?:\/[A-G](?:#|b|♯|♭)?)?$/i;

export function isChordLine(line) {
  const tokens = line.trim().split(/\s+/);
  return tokens.length > 0 && tokens.every(token => CHORD.test(token));
}

export function isTabLine(line) {
  return line.includes("|") && line.includes("--");
}

export function expandTabs(line, tabSize = 4) {
  let result = "";
  for (const char of line) {
    result += char === "\t" ? " ".repeat(tabSize - (result.length % tabSize)) : char;
  }
  return result;
}

// True when cutting before `col` would split a run of non-space characters.
function cutsToken(line, col) {
  return col > 0 && col < line.length && line[col] !== " " && line[col - 1] !== " ";
}

const leadingSpaces = line => line.length - line.replace(/^ +/, "").length;

// Wraps a chord line and its lyric line at the same columns, breaking at
// lyric word boundaries without ever splitting a chord.
export function wrapChordPair(chordLine, lyricLine, maxChars) {
  const rows = [];
  let chords = chordLine, lyric = lyricLine;
  while (Math.max(chords.length, lyric.length) > maxChars) {
    let cut = 0;
    for (let col = Math.min(maxChars, Math.max(chords.length, lyric.length) - 1); col > 0; col--) {
      if ((col >= lyric.length || lyric[col] === " ") && !cutsToken(lyric, col) && !cutsToken(chords, col)) { cut = col; break; }
    }
    if (!cut) {
      cut = maxChars;
      while (cut > 1 && cutsToken(chords, cut)) cut--;
    }
    rows.push([chords.slice(0, cut).trimEnd(), lyric.slice(0, cut).trimEnd()]);
    chords = chords.slice(cut);
    lyric = lyric.slice(cut);
    const trim = Math.min(chords ? leadingSpaces(chords) : Infinity, lyric ? leadingSpaces(lyric) : Infinity);
    if (Number.isFinite(trim) && trim > 0) { chords = chords.slice(trim); lyric = lyric.slice(trim); }
  }
  rows.push([chords.trimEnd(), lyric.trimEnd()]);
  return rows;
}

export function wrapLine(line, maxChars) {
  const rows = [];
  let rest = line;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(" ", maxChars);
    if (cut <= leadingSpaces(rest)) cut = maxChars;
    rows.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^ +/, "");
  }
  rows.push(rest.trimEnd());
  return rows;
}

// Display-time wrapping: chord/lyric pairs break together, guitar tab lines
// are never wrapped, everything else word-wraps. The stored text is untouched.
export function wrapSong(lines, maxChars) {
  maxChars = Math.max(8, Math.floor(maxChars));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = expandTabs(lines[i]);
    if (isTabLine(line)) { out.push(line); continue; }
    const next = i + 1 < lines.length ? expandTabs(lines[i + 1]) : null;
    if (next !== null && next.trim() && isChordLine(line) && line.trim() && !isChordLine(next) && !isTabLine(next)) {
      if (Math.max(line.length, next.length) > maxChars) {
        for (const [chords, lyric] of wrapChordPair(line, next, maxChars)) {
          if (chords) out.push(chords);
          if (lyric || !chords) out.push(lyric);
        }
      } else {
        out.push(line, next);
      }
      i++;
      continue;
    }
    if (line.length > maxChars) out.push(...wrapLine(line, maxChars));
    else out.push(line);
  }
  return out;
}

// Widths are measured at the minimum font size; monospace text scales with size.
export function chooseLayout(lineWidths, width, height, minFont, maxFont = 30, gap = 28) {
  if (!lineWidths.length || width <= 0 || height <= 0 || minFont <= 0) return null;
  const widest = lineWidths.reduce((max, value) => Math.max(max, value), 0);
  for (let fontSize = Math.max(minFont, maxFont); fontSize >= minFont; fontSize--) {
    const lineWidth = widest * fontSize / minFont;
    const maxColumns = Math.min(lineWidths.length, Math.floor((width + gap) / (lineWidth + gap)));
    const rows = Math.floor(height / (fontSize * LINE_HEIGHT));
    if (rows < 1 || maxColumns < 1) continue;
    const columns = Math.ceil(lineWidths.length / rows);
    if (columns <= maxColumns) return { fontSize, columns, rows: Math.ceil(lineWidths.length / columns) };
  }
  return null;
}

export function splitColumns(lines, columns) {
  const result = [];
  let start = 0;
  for (let remaining = columns; remaining > 1; remaining--) {
    let end = start + Math.ceil((lines.length - start) / remaining);
    if (end > start + 1 && end < lines.length &&
        isChordLine(lines[end - 1]) && lines[end].trim() && !isChordLine(lines[end])) {
      end--;
    }
    result.push(lines.slice(start, end));
    start = end;
  }
  result.push(lines.slice(start));
  return result;
}

export function scrollPosition(position, speed, elapsedSeconds, maximum) {
  return Math.min(Math.max(0, maximum), Math.max(0, position + Math.max(0, speed) * Math.max(0, elapsedSeconds)));
}

export function parseSongFile(name, text) {
  if (/\.txt$/i.test(name)) return { title: name.replace(/\.txt$/i, ""), content: text };
  if (!/\.json$/i.test(name)) throw new Error("Choose a .txt, .json, or .pdf file.");
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("This JSON file is not valid JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error('JSON must contain only "format", "title", and "content", with format "songbook-screen/v1" and text values.');
  if (data.format === BACKUP_FORMAT) throw new Error('This is a full library backup. Use "Restore backup" on the library screen instead.');
  if (Object.keys(data).sort().join(",") !== "content,format,title" ||
      data.format !== FORMAT || typeof data.title !== "string" || typeof data.content !== "string") {
    throw new Error('JSON must contain only "format", "title", and "content", with format "songbook-screen/v1" and text values.');
  }
  return { title: data.title, content: data.content };
}

export function buildBackup(songs, settings) {
  return {
    format: BACKUP_FORMAT,
    exported: new Date().toISOString(),
    songs: songs.map(({ title, content, duration }) =>
      Number(duration) >= 30 && Number(duration) <= 1200 ? { title, content, duration: Number(duration) } : { title, content }),
    settings: { minFont: String(settings.minFont) },
  };
}

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("This backup file is not valid JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.format !== BACKUP_FORMAT || !Array.isArray(data.songs)) {
    throw new Error("This is not a Songbook Screen backup file.");
  }
  const songs = data.songs.map(song => {
    if (!song || typeof song !== "object" || typeof song.title !== "string" || typeof song.content !== "string") {
      throw new Error("This backup file contains an invalid song entry.");
    }
    const entry = { title: song.title, content: song.content };
    if (Number(song.duration) >= 30 && Number(song.duration) <= 1200) entry.duration = Number(song.duration);
    return entry;
  });
  const settings = {};
  if (data.settings && typeof data.settings === "object") {
    if (Number(data.settings.minFont) >= 12 && Number(data.settings.minFont) <= 28) settings.minFont = String(data.settings.minFont);
  }
  return { songs, settings };
}

if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const title = $("song-title"), content = $("song-content"), view = $("reading-view"), display = $("song-display");
  const minFont = $("min-font");
  let songs = [], currentId = null, playing = false, frame = 0, lastTime = null, scrollValue = 0, messageTimer = 0;
  let renderFrame = 0, fileRequest = 0, viewMode = "home", backedUp = 0, duration = 180;

  const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const formatDuration = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  // The scroll pace derives from "finish the song in `duration` seconds", so it
  // is identical on every device, at every text size, and adjusts live.
  function currentSpeed() {
    return Math.max(1, (view.scrollHeight - view.clientHeight) / duration);
  }

  function setDuration(value) {
    duration = Math.min(1200, Math.max(30, Math.round(value / 15) * 15));
    const song = songs.find(entry => entry.id === currentId);
    if (song) song.duration = duration;
    $("duration-value").textContent = formatDuration(duration);
    persist();
  }

  function setView(mode) {
    viewMode = mode;
    document.body.classList.toggle("view-home", mode === "home");
    document.body.classList.toggle("view-add", mode === "add");
    document.body.classList.toggle("view-reader", mode === "reader");
    $("back-library").hidden = mode === "home";
    $("edit-current").hidden = mode !== "reader";
    $("fullscreen-toggle").hidden = mode !== "reader" || !document.documentElement.requestFullscreen;
    $("menu-button").hidden = mode !== "home";
    closeMenu();
    if (mode !== "reader") {
      pause();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
    document.body.classList.remove("topbar-hidden");
    document.title = mode === "reader" ? `${title.value || "Untitled song"} – Songbook Screen`
      : mode === "add" ? "Add a song – Songbook Screen" : "Songbook Screen";
    scheduleRender();
  }

  // Hash routes (#/, #/add, #/song/<id>) so views and songs can be bookmarked.
  function route() {
    const hash = location.hash;
    if (hash.startsWith("#/song/")) {
      const id = decodeURIComponent(hash.slice("#/song/".length));
      const song = songs.find(entry => entry.id === id);
      if (!song || ((song.id !== currentId || isDirty()) && !mayReplace())) { location.replace("#/"); return; }
      if (song.id !== currentId || isDirty()) {
        currentId = song.id; title.value = song.title; content.value = song.content;
        duration = Number(song.duration) >= 30 && Number(song.duration) <= 1200 ? Number(song.duration) : 180;
        persist(); renderLibrary(); resetScroll();
      }
      setView("reader");
    } else if (hash === "#/add") {
      setView("add");
    } else {
      setView("home");
    }
  }

  function notify(text, error = false) {
    const message = $("message");
    message.textContent = text;
    message.classList.toggle("error", error);
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { message.textContent = ""; }, error ? 10000 : 4000);
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        songs, draft: { id: currentId, title: title.value, content: content.value, duration },
        minFont: minFont.value, backedUp
      }));
      return true;
    } catch {
      notify("Could not save on this device. Storage may be full or unavailable; keep this page open to avoid losing your text.", true);
      return false;
    }
  }

  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (!saved || typeof saved !== "object") return;
      if (Array.isArray(saved.songs)) songs = saved.songs.filter(song =>
        song && typeof song.id === "string" && typeof song.title === "string" && typeof song.content === "string");
      if (saved.draft && typeof saved.draft.title === "string" && typeof saved.draft.content === "string") {
        title.value = saved.draft.title;
        content.value = saved.draft.content;
        currentId = songs.some(song => song.id === saved.draft.id) ? saved.draft.id : null;
        if (Number(saved.draft.duration) >= 30 && Number(saved.draft.duration) <= 1200) duration = Number(saved.draft.duration);
      }
      if (Number(saved.minFont) >= 12 && Number(saved.minFont) <= 28) minFont.value = saved.minFont;
      if (Number(saved.backedUp) > 0) backedUp = Number(saved.backedUp);
    } catch {
      notify("Your saved data could not be read. New changes may not be retained.", true);
    }
  }

  function isDirty() {
    const saved = songs.find(song => song.id === currentId);
    return saved ? saved.title !== title.value || saved.content !== content.value : Boolean(title.value || content.value);
  }

  function mayReplace() {
    return !isDirty() || confirm("Replace the current unsaved text? Save it to your library first if you want to keep it.");
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    lastTime = null;
    $("scroll-toggle").innerHTML = '<span aria-hidden="true">▶</span><span class="label">Start scrolling</span>';
    $("scroll-toggle").setAttribute("aria-label", "Start scrolling");
  }

  function animate(time) {
    if (!playing) return;
    if (lastTime !== null) {
      const maximum = view.scrollHeight - view.clientHeight;
      if (Math.abs(view.scrollTop - scrollValue) > 1) scrollValue = view.scrollTop;
      scrollValue = scrollPosition(scrollValue, currentSpeed(), (time - lastTime) / 1000, maximum);
      view.scrollTop = scrollValue;
      if (scrollValue >= maximum) { pause(); return; }
    }
    lastTime = time;
    frame = requestAnimationFrame(animate);
  }

  function toggleScroll() {
    if (playing) { pause(); return; }
    if ($("scroll-toggle").disabled) return;
    if (view.scrollTop >= view.scrollHeight - view.clientHeight - 1) view.scrollTop = 0;
    playing = true;
    lastTime = null;
    scrollValue = view.scrollTop;
    $("scroll-toggle").innerHTML = '<span aria-hidden="true">Ⅱ</span><span class="label">Pause scrolling</span>';
    $("scroll-toggle").setAttribute("aria-label", "Pause scrolling");
    frame = requestAnimationFrame(animate);
  }

  // Reset only rewinds; whether scrolling is running stays the user's choice.
  function resetScroll() {
    view.scrollTop = 0;
    view.scrollLeft = 0;
    scrollValue = 0;
  }

  function renderLibrary() {
    const list = $("library-list");
    list.replaceChildren();
    $("library-count").textContent = songs.length;
    const filter = $("library-search").value.trim().toLocaleLowerCase();
    const visible = songs.filter(song => (song.title || "Untitled song").toLocaleLowerCase().includes(filter));
    const empty = $("library-empty");
    empty.hidden = visible.length > 0;
    empty.textContent = songs.length
      ? "No songs match your search."
      : "No songs yet. Choose “Add song” to download or import your first one.";
    for (const song of visible) {
      const item = document.createElement("li"), load = document.createElement("button"), remove = document.createElement("button");
      load.type = remove.type = "button";
      load.className = "song-load";
      load.textContent = song.title || "Untitled song";
      if (song.id === currentId) load.setAttribute("aria-current", "true");
      load.addEventListener("click", () => {
        const target = `#/song/${encodeURIComponent(song.id)}`;
        if (location.hash === target) route();
        else location.hash = target;
      });
      remove.className = "song-delete";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Delete ${song.title || "Untitled song"} from library`);
      remove.addEventListener("click", () => {
        if (!confirm(`Remove "${song.title || "Untitled song"}" from your library?`)) return;
        songs = songs.filter(entry => entry.id !== song.id);
        if (currentId === song.id) currentId = null;
        if (persist()) notify("Removed from your library. The open text is unchanged.");
        renderLibrary();
      });
      item.append(load, remove); list.append(item);
    }
    updateBackupStatus();
  }

  function measuredWidths(lines, fontSize) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.font = `${fontSize}px ${getComputedStyle(display).getPropertyValue("--mono")}`;
    const tabWidth = ctx.measureText("    ").width;
    return lines.map(line => {
      let width = 0;
      const parts = line.split("\t");
      parts.forEach((part, index) => {
        if (index && tabWidth) width = (Math.floor(width / tabWidth) + 1) * tabWidth;
        width += ctx.measureText(part).width;
      });
      return width;
    });
  }

  function fillColumns(lines, layout) {
    display.replaceChildren();
    for (const column of splitColumns(lines, layout.columns)) {
      const pre = document.createElement("pre");
      pre.style.fontSize = `${layout.fontSize}px`;
      pre.textContent = column.join("\n");
      display.append(pre);
    }
  }

  function updateDurationControl(enabled) {
    $("duration-value").textContent = formatDuration(duration);
    $("duration-down").disabled = $("duration-up").disabled = !enabled;
  }

  function render() {
    // Re-layout must survive mid-song: keep the scroll position and playback.
    const wasPlaying = playing;
    const previousTop = view.scrollTop, previousLeft = view.scrollLeft;
    pause();
    $("reading-title").textContent = (title.value || "Untitled song").toLocaleUpperCase();
    $("font-output").textContent = `${minFont.value} px`;
    const hasText = content.value.length > 0;
    $("reader-empty").hidden = hasText;
    display.replaceChildren();
    if (!hasText) {
      $("layout-status").textContent = "Add a song to begin.";
      $("reading-mode").textContent = "READY TO READ";
      $("reading-detail").textContent = "YOUR SPACE TO PLAY";
      $("scroll-toggle").disabled = $("scroll-reset").disabled = true;
      updateDurationControl(false);
      return;
    }
    const lines = content.value.split(/\r\n|\r|\n/);
    const style = getComputedStyle(display);
    const gap = parseFloat(style.columnGap) || 0;
    const availableHeight = view.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const widths = measuredWidths(lines, Number(minFont.value));
    let layout = null;
    display.classList.remove("scroll-mode");
    let maxFont = 30;
    while (maxFont >= Number(minFont.value)) {
      layout = chooseLayout(widths, view.clientWidth - 2, availableHeight - 2, Number(minFont.value), maxFont, gap);
      if (!layout) break;
      fillColumns(lines, layout);
      if (view.scrollWidth <= view.clientWidth && view.scrollHeight <= view.clientHeight) break;
      maxFont = layout.fontSize - 1;
      layout = null;
    }
    if (!layout) {
      display.classList.add("scroll-mode");
      const charWidth = measuredWidths(["0"], Number(minFont.value))[0] || 1;
      fillColumns(wrapSong(lines, (view.clientWidth - 2) / charWidth), { columns: 1, fontSize: Number(minFont.value) });
    }
    const verticalScroll = view.scrollHeight > view.clientHeight;
    const horizontalScroll = view.scrollWidth > view.clientWidth;
    $("layout-status").textContent = layout
      ? `Fits on screen · ${layout.columns} ${layout.columns === 1 ? "column" : "columns"} · ${layout.fontSize} px`
      : `Scrolling required${horizontalScroll ? " · scroll sideways for long lines" : ""}.`;
    $("reading-mode").textContent = layout ? "FITS ON SCREEN" : "SCROLLING VIEW";
    $("reading-detail").textContent = layout ? `${layout.columns} ${layout.columns === 1 ? "COLUMN" : "COLUMNS"}` : "SCROLL AT YOUR PACE";
    $("scroll-toggle").disabled = !verticalScroll;
    $("scroll-reset").disabled = !verticalScroll && !horizontalScroll;
    view.scrollTop = previousTop;
    view.scrollLeft = previousLeft;
    scrollValue = view.scrollTop;
    if (wasPlaying && verticalScroll && view.scrollTop < view.scrollHeight - view.clientHeight - 1) toggleScroll();
    updateDurationControl(verticalScroll);
  }

  function scheduleRender() {
    cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(render);
  }

  title.addEventListener("input", () => { persist(); scheduleRender(); });
  content.addEventListener("input", () => { persist(); scheduleRender(); });
  minFont.addEventListener("input", () => { persist(); scheduleRender(); });
  function stepperHold(button, delta) {
    let delay = 0, repeat = 0;
    const stop = () => { clearTimeout(delay); clearInterval(repeat); };
    button.addEventListener("pointerdown", () => {
      setDuration(duration + delta);
      delay = setTimeout(() => { repeat = setInterval(() => setDuration(duration + delta), 110); }, 450);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach(type => button.addEventListener(type, stop));
    // Keyboard activation arrives as a click with detail 0.
    button.addEventListener("click", event => { if (event.detail === 0) setDuration(duration + delta); });
  }
  stepperHold($("duration-down"), -15);
  stepperHold($("duration-up"), 15);
  $("save-song").addEventListener("click", () => {
    if (!content.value.length) { notify("Add some song text before saving.", true); return; }
    const existing = songs.find(song => song.id === currentId);
    if (existing) { existing.title = title.value; existing.content = content.value; }
    else {
      currentId = newId();
      songs.unshift({ id: currentId, title: title.value, content: content.value, duration });
    }
    if (persist()) notify("Saved to your library.");
    renderLibrary();
  });
  $("new-song").addEventListener("click", () => {
    if (!mayReplace()) return;
    currentId = null; title.value = ""; content.value = ""; duration = 180;
    persist(); renderLibrary(); resetScroll(); scheduleRender(); title.focus();
  });
  async function readPdf(file) {
    try {
      const { extractPdf } = await import("./pdf-import.js");
      const song = await extractPdf(file);
      if (!song || typeof song.title !== "string" || typeof song.content !== "string") throw new Error("The PDF importer returned invalid song text.");
      return song;
    } catch (error) {
      throw new Error(`Could not import PDF: ${error?.message || String(error)}`);
    }
  }

  function openSong(song) {
    if (!mayReplace()) return false;
    currentId = null; title.value = song.title; content.value = song.content; duration = 180;
    const saved = persist();
    renderLibrary(); resetScroll(); scheduleRender();
    if (saved && song.warning) notify(song.warning, true);
    return true;
  }

  $("file-input").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const request = ++fileRequest;
    try {
      const song = /\.pdf$/i.test(file.name) ? await readPdf(file) : parseSongFile(file.name, await file.text());
      if (request === fileRequest) openSong(song);
    } catch (error) { notify(error.message || "Could not read this file.", true); }
  });
  const STEPS = ["search", "selected", "generate", "read"];
  const STEP_FILL = { search: 12, selected: 35, generate: 55, read: 88 };
  let download = null;

  function progressStep(step, text) {
    const index = STEPS.indexOf(step);
    document.querySelectorAll(".progress-steps li").forEach((item, i) => {
      item.classList.toggle("is-done", i < index);
      item.classList.toggle("is-active", i === index);
      item.classList.remove("is-error");
    });
    if (text) document.querySelector(`.progress-steps [data-step="${step}"]`).textContent = text;
    $("progress-fill").style.width = `${STEP_FILL[step]}%`;
  }

  function progressFinish(state, titleText, note = "") {
    clearInterval(download?.timer);
    const panel = $("download-progress");
    panel.classList.remove("is-running");
    panel.classList.toggle("is-error", state === "error");
    $("progress-title").textContent = titleText;
    $("progress-note").textContent = note;
    $("progress-retry").hidden = state !== "error";
    $("progress-cancel").textContent = "Close";
    if (state === "error") document.querySelector(".progress-steps .is-active")?.classList.replace("is-active", "is-error");
    if (state === "done") {
      document.querySelectorAll(".progress-steps li").forEach(item => { item.classList.remove("is-active"); item.classList.add("is-done"); });
      $("progress-fill").style.width = "100%";
    }
  }

  function setDownloading(active) {
    $("download-button").disabled = active;
    $("download-query").readOnly = active;
    document.querySelectorAll('input[name="download-type"]').forEach(input => { input.disabled = active; });
  }

  function handleProgress(event, query) {
    if (event.step === "search") progressStep("search", "Searching Ultimate Guitar");
    else if (event.step === "selected") {
      $("progress-title").textContent = `Found "${event.title}"`;
      progressStep("selected", `Picked ${event.title}`);
    } else if (event.step === "details") {
      const item = document.querySelector('.progress-steps [data-step="selected"]');
      item.textContent += ` · ${event.kind} · ★${event.rating} · ${event.votes} votes`;
    } else if (event.step === "generate") progressStep("generate", "Getting the song");
    else if (event.step === "retry") {
      $("progress-note").textContent = `Ultimate Guitar didn't respond, so the download is trying again (attempt ${event.attempt} of ${event.attempts}).`;
      $("progress-title").textContent = `Downloading "${query}"`;
      progressStep("search", "Searching Ultimate Guitar");
    }
  }

  async function readEvents(response, onEvent) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) onEvent(JSON.parse(line));
      }
    }
  }

  function keepDownload() {
    const existing = songs.find(song => song.title === title.value && song.content === content.value);
    if (existing) { currentId = existing.id; persist(); return "It was already in your library."; }
    currentId = newId();
    songs.unshift({ id: currentId, title: title.value, content: content.value, duration });
    return persist() ? "Saved to your library." : "It couldn't be saved automatically; storage may be full.";
  }

  $("download-form").addEventListener("submit", async event => {
    event.preventDefault();
    const query = $("download-query").value.trim();
    if (!query || download) return;
    const request = ++fileRequest;
    const started = Date.now();
    download = { abort: new AbortController(), timer: 0 };
    const panel = $("download-progress");
    panel.hidden = false;
    panel.classList.add("is-running");
    panel.classList.remove("is-error");
    $("progress-title").textContent = `Downloading "${query}"`;
    $("progress-note").textContent = "";
    $("progress-retry").hidden = true;
    $("progress-cancel").textContent = "Cancel";
    $("progress-time").textContent = "0:00";
    download.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      $("progress-time").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }, 1000);
    ["Searching Ultimate Guitar", "Choosing the best version", "Getting the song", "Preparing chords and lyrics"]
      .forEach((text, i) => { document.querySelectorAll(".progress-steps li")[i].textContent = text; });
    progressStep("search");
    setDownloading(true);
    try {
      const response = await fetch("api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, type: document.querySelector('input[name="download-type"]:checked')?.value || "" }),
        signal: download.abort.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || `Download failed (${response.status}).`);
      }
      let result = null;
      await readEvents(response, item => {
        if (item.type === "progress") handleProgress(item, query);
        else if (item.type === "error") throw new Error(item.error);
        else if (item.type === "done") result = item;
      });
      if (!result) throw new Error("The server stopped before the download finished.");
      progressStep("read", "Preparing chords and lyrics");
      const song = typeof result.text === "string"
        ? { title: result.title, content: result.text.replace(/\n+$/, "") }
        : await readPdf(new File([Uint8Array.from(atob(result.pdf), char => char.charCodeAt(0))], `${result.title}.pdf`, { type: "application/pdf" }));
      if (request !== fileRequest) return;
      if (!openSong(song)) { progressFinish("done", "Download kept aside", "The current unsaved text was kept."); return; }
      const note = keepDownload();
      renderLibrary();
      progressFinish("done", `Ready: ${song.title}`, note);
      view.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setTimeout(() => { if (!download && request === fileRequest) $("download-progress").hidden = true; }, 4000);
    } catch (error) {
      if (error.name === "AbortError") { $("download-progress").hidden = true; notify("Download cancelled."); return; }
      progressFinish("error", "Download failed",
        error instanceof TypeError ? "Could not reach the download server. Is it still running?" : error.message);
    } finally {
      clearInterval(download.timer);
      download = null;
      setDownloading(false);
    }
  });
  $("progress-cancel").addEventListener("click", () => {
    if (download) download.abort.abort();
    else $("download-progress").hidden = true;
  });
  fetch("api/status", { cache: "no-store" }).then(response => response.ok ? response.json() : null).then(data => {
    if (!data) return;
    $("download-form").hidden = false;
    if (!data.ugpdf) {
      $("download-button").disabled = true;
      $("download-status").classList.add("download-warning");
      $("download-status").textContent = "Download is unavailable: the server can't find ugpdf. Install ugpdf (github.com/ltpitt/ultimateguitar-tab-to-pdf) and restart the server, or set UGPDF to its path.";
    }
  }).catch(() => {});
  function closeMenu() {
    $("app-menu").hidden = true;
    $("menu-button").setAttribute("aria-expanded", "false");
  }

  function updateBackupStatus() {
    const days = backedUp ? Math.floor((Date.now() - backedUp) / 86_400_000) : null;
    $("backup-status").textContent = backedUp
      ? `Last backed up ${days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}`
      : "Last backed up: never";
    $("menu-dot").hidden = !(songs.length && (!backedUp || days > 30));
  }

  $("menu-button").addEventListener("click", () => {
    const menu = $("app-menu");
    menu.hidden = !menu.hidden;
    $("menu-button").setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("pointerdown", event => {
    if (!$("app-menu").hidden && !event.target.closest(".menu-wrap")) closeMenu();
  });
  $("backup-button").addEventListener("click", () => {
    closeMenu();
    const backup = buildBackup(songs, { minFont: minFont.value });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
    link.download = `songbook-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    backedUp = Date.now();
    persist();
    updateBackupStatus();
    notify(`Backup of ${songs.length} ${songs.length === 1 ? "song" : "songs"} downloaded. Keep the file somewhere safe.`);
  });
  $("restore-button").addEventListener("click", () => { closeMenu(); $("restore-input").click(); });
  $("restore-input").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const { songs: incoming, settings } = parseBackup(await file.text());
      let added = 0, skipped = 0;
      for (const song of incoming) {
        if (songs.some(entry => entry.title === song.title && entry.content === song.content)) { skipped++; continue; }
        songs.push({ id: newId(), title: song.title, content: song.content, ...(song.duration ? { duration: song.duration } : {}) });
        added++;
      }
      if (settings.minFont) minFont.value = settings.minFont;
      persist(); renderLibrary(); scheduleRender();
      notify(`Restored ${added} ${added === 1 ? "song" : "songs"}${skipped ? ` (${skipped} already in your library)` : ""}.`);
    } catch (error) {
      notify(error.message || "Could not restore this backup.", true);
    }
  });
  $("add-song").addEventListener("click", () => {
    location.hash = "#/add";
    requestAnimationFrame(() => ($("download-form").hidden ? title : $("download-query")).focus());
  });
  $("back-library").addEventListener("click", () => { location.hash = "#/"; });
  $("edit-current").addEventListener("click", () => { location.hash = "#/add"; });
  $("fullscreen-toggle").addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => notify("Full screen is not available here.", true));
  });
  // Focus mode: in full screen only the song and its controls are visible,
  // and the controls fade away after a few idle seconds.
  let idleTimer = 0;
  function wakeControls() {
    document.body.classList.remove("controls-idle");
    clearTimeout(idleTimer);
    if (document.fullscreenElement) idleTimer = setTimeout(() => document.body.classList.add("controls-idle"), 3000);
  }
  ["pointermove", "pointerdown", "keydown"].forEach(type => document.addEventListener(type, wakeControls, { passive: true }));
  $("fullscreen-exit").addEventListener("click", () => document.exitFullscreen().catch(() => {}));
  // Topbar recedes while reading down the song and returns on scroll-up.
  let scrollAnchor = 0;
  view.addEventListener("scroll", () => {
    if (viewMode !== "reader") return;
    const top = view.scrollTop;
    const nearEnd = top > view.scrollHeight - view.clientHeight - 80;
    const hidden = document.body.classList.contains("topbar-hidden");
    if (!hidden) {
      if (top > scrollAnchor + 24 && top > 60) { document.body.classList.add("topbar-hidden"); scrollAnchor = top; }
      else if (top < scrollAnchor) scrollAnchor = top;
    } else if ((top < scrollAnchor - 24 && !nearEnd) || top <= 60) {
      document.body.classList.remove("topbar-hidden");
      scrollAnchor = top;
    } else if (top > scrollAnchor) {
      scrollAnchor = top;
    }
  }, { passive: true });
  let fullscreenExitTime = 0;
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) fullscreenExitTime = Date.now();
    document.body.classList.toggle("is-fullscreen", Boolean(document.fullscreenElement));
    wakeControls();
    const label = document.fullscreenElement ? "Exit full screen" : "Full screen";
    $("fullscreen-toggle").innerHTML = `<span aria-hidden="true">⛶</span><span class="label">${label}</span>`;
    $("fullscreen-toggle").setAttribute("aria-label", label);
    scheduleRender();
  });
  $("library-search").addEventListener("input", renderLibrary);
  $("scroll-toggle").addEventListener("click", toggleScroll);
  $("scroll-reset").addEventListener("click", resetScroll);
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      if (!$("app-menu").hidden) { event.preventDefault(); closeMenu(); return; }
      // One Escape leaves full screen (even where the browser doesn't do it
      // natively); the next one leaves the reader.
      if (document.fullscreenElement) { event.preventDefault(); document.exitFullscreen().catch(() => {}); }
      else if (viewMode !== "home" && Date.now() - fullscreenExitTime > 500) { event.preventDefault(); location.hash = "#/"; }
      return;
    }
    if (event.target.closest("input, textarea, select, button, [contenteditable='true']")) return;
    if (event.code === "Space") { event.preventDefault(); toggleScroll(); }
    else if (event.key.toLowerCase() === "r") { event.preventDefault(); resetScroll(); }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  window.addEventListener("resize", scheduleRender);
  window.addEventListener("hashchange", route);
  if ("ResizeObserver" in window) new ResizeObserver(scheduleRender).observe(view);
  // Re-measure once the bundled song font arrives, so widths match what is shown.
  if (document.fonts?.ready) document.fonts.ready.then(scheduleRender);
  restore(); renderLibrary(); route();
  // Ask the browser to protect this origin's storage from eviction.
  navigator.storage?.persist?.().catch(() => {});
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    const status = $("offline-status");
    const failOffline = () => {
      status.textContent = "Offline support unavailable.";
      notify("Offline support could not be enabled. Your song remains available on this page.", true);
    };
    status.textContent = "Preparing offline access…";
    // When an updated service worker takes over, reload once so the page
    // runs the new version instead of mixing old scripts with a new server.
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) location.reload();
      hadController = true;
    });
    navigator.serviceWorker.register("service-worker.js").then(registration => {
      const installing = registration.installing;
      if (installing) {
        const checkInstallation = () => {
          if (installing.state === "redundant" && !registration.active) failOffline();
        };
        installing.addEventListener("statechange", checkInstallation);
        checkInstallation();
      }
      return navigator.serviceWorker.ready;
    }).then(() => { status.textContent = "Ready for offline use."; }).catch(failOffline);
  } else {
    $("offline-status").textContent = "Offline use requires HTTPS or localhost.";
  }
}
