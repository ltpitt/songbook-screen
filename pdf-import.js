import { getDocument, GlobalWorkerOptions, Util } from "./node_modules/pdfjs-dist/legacy/build/pdf.min.mjs";

GlobalWorkerOptions.workerSrc = new URL(
  "./node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  import.meta.url,
).href;

function assetDirectory(path) {
  const url = new URL(path, import.meta.url);
  if (typeof process !== "undefined" && process.versions?.node && url.protocol === "file:") {
    return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
  }
  return url.href;
}

function pageText(textContent, viewport) {
  const items = textContent.items
    .filter((item) => typeof item.str === "string" && item.str.length)
    .map((item) => {
      const transform = Util.transform(viewport.transform, item.transform);
      return {
        text: item.str,
        x: transform[4],
        y: transform[5],
        width: Math.abs(item.width * viewport.scale),
        height: Math.max(Math.hypot(transform[2], transform[3]), 1),
      };
    });
  if (!items.some((item) => item.text.trim())) return "";

  const visible = items.filter((item) => item.text.trim());
  const totalCharacters = visible.reduce((sum, item) => sum + [...item.text].length, 0);
  const totalWidth = visible.reduce((sum, item) => sum + item.width, 0);
  const cellWidth = Math.max(totalWidth / totalCharacters || 1, 1);
  const left = visible.reduce((minimum, item) => Math.min(minimum, item.x), Infinity);
  const lines = [];

  for (const item of items.sort((a, b) => a.y - b.y || a.x - b.x)) {
    let line = lines.find((candidate) =>
      Math.abs(candidate.y - item.y) <= Math.min(candidate.height, item.height) * 0.3,
    );
    if (!line) {
      line = { y: item.y, height: item.height, items: [] };
      lines.push(line);
    }
    line.items.push(item);
  }

  return lines.map((line) => {
    let text = "";
    let end = left;
    for (const item of line.items.sort((a, b) => a.x - b.x)) {
      const gap = item.x - end;
      if (gap > cellWidth * 0.3) {
        text += " ".repeat(Math.min(Math.round(gap / cellWidth), 200));
      }
      text += item.text.trim()
        ? item.text
        : " ".repeat(Math.min(Math.max(item.text.length, Math.round(item.width / cellWidth)), 200));
      end = Math.max(end, item.x + item.width);
    }
    return text.trimEnd();
  }).filter((line) => line.trim()).join("\n");
}

export async function extractPdf(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = getDocument({
    data,
    cMapUrl: assetDirectory("./node_modules/pdfjs-dist/cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: assetDirectory("./node_modules/pdfjs-dist/standard_fonts/"),
  });
  try {
    const pdf = await loadingTask.promise;
    const pages = [];
    const emptyPages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent();
        const text = pageText(content, page.getViewport({ scale: 1 }));
        pages.push(text);
        if (!text) emptyPages.push(number);
      } finally {
        page.cleanup();
      }
    }
    const content = pages.filter(Boolean).join("\n\n");
    if (!content.trim()) {
      throw new Error("This PDF has no extractable text. Scanned PDFs require OCR.");
    }
    const title = (file.name || "").replace(/\.pdf$/i, "").trim() || "Untitled";
    const result = { title, content };
    if (emptyPages.length) {
      result.warning = `No text was found on PDF page${emptyPages.length === 1 ? "" : "s"} ${emptyPages.join(", ")}. Check the original for blank or scanned pages.`;
    }
    return result;
  } finally {
    await loadingTask.destroy();
  }
}
