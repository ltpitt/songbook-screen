import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPdf } from "../pdf-import.js";

function syntheticPdf(pageStreams) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pageStreams.length} /Kids [${pageStreams.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
  ];
  for (const [index, stream] of pageStreams.entries()) {
    const streamId = 5 + index * 2;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([pdf], "original-song.PDF", { type: "application/pdf" });
}

function text(x, y, value) {
  return `BT /F1 12 Tf ${x} ${y} Td (${value}) Tj ET`;
}

test("extracts coordinate-ordered lines and aligned chords across pages", async () => {
  const file = syntheticPdf([
    [
      text(144, 680, "world"),
      text(144, 700, "G"),
      text(72, 680, "hello"),
      text(72, 700, "C"),
      text(86.4, 660, "indented"),
    ].join("\n"),
    text(72, 700, "second page"),
  ]);
  const result = await extractPdf(file);
  assert.equal(result.title, "original-song");
  assert.equal(result.content, "C         G\nhello     world\n  indented\n\nsecond page");
});

test("preserves the width of spaces within a PDF text run", async () => {
  const file = syntheticPdf([[
    text(72, 700, "C    G"),
    text(72, 680, "one  two"),
  ].join("\n")]);
  const result = await extractPdf(file);
  assert.equal(result.content, "C    G\none  two");
});

test("rejects PDFs without extractable text", async () => {
  await assert.rejects(extractPdf(syntheticPdf(["", ""])), /no extractable text/i);
  await assert.rejects(extractPdf(syntheticPdf([text(72, 700, "   ")])), /no extractable text/i);
});

test("keeps text from nonempty pages and handles an empty filename stem", async () => {
  const source = syntheticPdf(["", text(72, 700, "page two")]);
  const result = await extractPdf(new File([source], ".pdf"));
  assert.equal(result.title, "Untitled");
  assert.equal(result.content, "page two");
  assert.match(result.warning, /page 1.*blank or scanned/i);
});

test("rejects invalid PDFs", async () => {
  await assert.rejects(extractPdf(new File(["not a PDF"], "broken.pdf")));
});
