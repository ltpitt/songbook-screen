import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPdf } from "../pdf-import.js";
import { pdfSource, text } from "./pdf-fixture.js";

const syntheticPdf = pageStreams => new File([pdfSource(pageStreams)], "original-song.PDF", { type: "application/pdf" });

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
