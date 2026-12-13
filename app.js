const FORMAT = "songbook-screen/v1";
const STORAGE_KEY = "songbook-screen/v1";
const LINE_HEIGHT = 1.35;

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
  const chord = /^[A-G](?:#|b|♯|♭)?(?:(?:maj|min|dim|aug|sus|add|m)|\d|[#b+()-])*(?:\/[A-G](?:#|b|♯|♭)?)?$/i;
  const isChordLine = line => {
    const tokens = line.trim().split(/\s+/);
    return tokens.length > 0 && tokens.every(token => chord.test(token));
  };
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
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      Object.keys(data).sort().join(",") !== "content,format,title" ||
      data.format !== FORMAT || typeof data.title !== "string" || typeof data.content !== "string") {
    throw new Error('JSON must contain only "format", "title", and "content", with format "songbook-screen/v1" and text values.');
  }
  return { title: data.title, content: data.content };
}

if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const title = $("song-title"), content = $("song-content"), view = $("reading-view"), display = $("song-display");
  const minFont = $("min-font"), speed = $("scroll-speed");
  let songs = [], currentId = null, playing = false, frame = 0, lastTime = null, scrollValue = 0, messageTimer = 0;
  let renderFrame = 0, fileRequest = 0;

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
        songs, draft: { id: currentId, title: title.value, content: content.value },
        minFont: minFont.value, speed: speed.value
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
      }
      if (Number(saved.minFont) >= 12 && Number(saved.minFont) <= 28) minFont.value = saved.minFont;
      if (Number(saved.speed) >= 5 && Number(saved.speed) <= 120) speed.value = saved.speed;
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
    $("scroll-toggle").innerHTML = '<span aria-hidden="true">▶</span> Start scrolling';
  }

  function animate(time) {
    if (!playing) return;
    if (lastTime !== null) {
      const maximum = view.scrollHeight - view.clientHeight;
      if (Math.abs(view.scrollTop - scrollValue) > 1) scrollValue = view.scrollTop;
      scrollValue = scrollPosition(scrollValue, Number(speed.value), (time - lastTime) / 1000, maximum);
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
    $("scroll-toggle").innerHTML = '<span aria-hidden="true">Ⅱ</span> Pause scrolling';
    frame = requestAnimationFrame(animate);
  }

  function resetScroll() { pause(); view.scrollTop = 0; view.scrollLeft = 0; }

  function renderLibrary() {
    const list = $("library-list");
    list.replaceChildren();
    $("library-count").textContent = songs.length;
    $("library-empty").hidden = songs.length > 0;
    for (const song of songs) {
      const item = document.createElement("li"), load = document.createElement("button"), remove = document.createElement("button");
      load.type = remove.type = "button";
      load.className = "song-load";
      load.textContent = song.title || "Untitled song";
      if (song.id === currentId) load.setAttribute("aria-current", "true");
      load.addEventListener("click", () => {
        if (song.id === currentId && !isDirty()) return;
        if (!mayReplace()) return;
        currentId = song.id; title.value = song.title; content.value = song.content;
        persist(); renderLibrary(); resetScroll(); scheduleRender();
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

  function render() {
    pause();
    $("reading-title").textContent = (title.value || "Untitled song").toLocaleUpperCase();
    $("font-output").textContent = `${minFont.value} px`;
    $("speed-output").textContent = `${speed.value} px/s`;
    const hasText = content.value.length > 0;
    $("reader-empty").hidden = hasText;
    display.replaceChildren();
    if (!hasText) {
      $("layout-status").textContent = "Add a song to begin.";
      $("reading-mode").textContent = "READY TO READ";
      $("reading-detail").textContent = "YOUR SPACE TO PLAY";
      $("scroll-toggle").disabled = $("scroll-reset").disabled = true;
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
      fillColumns(lines, { columns: 1, fontSize: Number(minFont.value) });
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
  }

  function scheduleRender() {
    cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(render);
  }

  title.addEventListener("input", () => { persist(); scheduleRender(); });
  content.addEventListener("input", () => { persist(); scheduleRender(); });
  minFont.addEventListener("input", () => { persist(); scheduleRender(); });
  speed.addEventListener("input", () => { $("speed-output").textContent = `${speed.value} px/s`; persist(); });
  $("save-song").addEventListener("click", () => {
    if (!content.value.length) { notify("Add some song text before saving.", true); return; }
    const existing = songs.find(song => song.id === currentId);
    if (existing) { existing.title = title.value; existing.content = content.value; }
    else {
      if (songs.length >= 30) { notify("Your library is full. Remove a song before saving another.", true); return; }
      currentId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      songs.unshift({ id: currentId, title: title.value, content: content.value });
    }
    if (persist()) notify("Saved to your library.");
    renderLibrary();
  });
  $("new-song").addEventListener("click", () => {
    if (!mayReplace()) return;
    currentId = null; title.value = ""; content.value = "";
    persist(); renderLibrary(); resetScroll(); scheduleRender(); title.focus();
  });
  $("file-input").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const request = ++fileRequest;
    try {
      let song;
      if (/\.pdf$/i.test(file.name)) {
        try {
          const { extractPdf } = await import("./pdf-import.js");
          song = await extractPdf(file);
          if (!song || typeof song.title !== "string" || typeof song.content !== "string") throw new Error("The PDF importer returned invalid song text.");
        } catch (error) {
          throw new Error(`Could not import PDF: ${error?.message || String(error)}`);
        }
      } else {
        song = parseSongFile(file.name, await file.text());
      }
      if (request !== fileRequest || !mayReplace()) return;
      currentId = null; title.value = song.title; content.value = song.content;
      const saved = persist();
      renderLibrary(); resetScroll(); scheduleRender();
      if (saved && song.warning) notify(song.warning, true);
    } catch (error) { notify(error.message || "Could not read this file.", true); }
  });
  $("edit-toggle").addEventListener("click", () => {
    const workspace = $("workspace");
    workspace.hidden = !workspace.hidden;
    $("edit-toggle").setAttribute("aria-expanded", String(!workspace.hidden));
    $("edit-toggle").textContent = workspace.hidden ? "Edit song" : "Close editor";
    document.body.classList.toggle("editor-closed", workspace.hidden);
    scheduleRender();
  });
  $("scroll-toggle").addEventListener("click", toggleScroll);
  $("scroll-reset").addEventListener("click", resetScroll);
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
        event.target.closest("input, textarea, select, button, [contenteditable='true']")) return;
    if (event.code === "Space") { event.preventDefault(); toggleScroll(); }
    else if (event.key.toLowerCase() === "r") { event.preventDefault(); resetScroll(); }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  window.addEventListener("resize", scheduleRender);
  if ("ResizeObserver" in window) new ResizeObserver(scheduleRender).observe(view);
  restore(); renderLibrary(); scheduleRender();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    const status = $("offline-status");
    const failOffline = () => {
      status.textContent = "Offline support unavailable.";
      notify("Offline support could not be enabled. Your song remains available on this page.", true);
    };
    status.textContent = "Preparing offline access…";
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
