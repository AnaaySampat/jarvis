import { expect, it } from "vitest";
import { pdfText } from "./pdfText";

/** pdf.js itself, with the worker where Node finds it. */
const inNode = async () => {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createRequire } = await import("node:module");
  const { pathToFileURL } = await import("node:url");
  const at = createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
  lib.GlobalWorkerOptions.workerSrc = pathToFileURL(at).href;
  return lib;
};

/** A one-page PDF, 200 by 100, with each line's words at its place (from the bottom left). */
function pdf(lines, more = "") {
  const text = lines.map(([x, y, s]) => `BT /F1 10 Tf ${x} ${y} Td (${s}) Tj ET`).join("\n");
  const parts = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>${more}>>`,
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const at = parts.map((p, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj${p}endobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

it("gives the words and their places, from the top", async () => {
  const read = await pdfText(
    pdf([
      [20, 80, "DAY"],
      [60, 40, "Vectors"],
    ]),
    inNode,
  );
  expect(read.ok && read.boxes.map((b) => [b.s, Math.round(b.x), Math.round(b.y)])).toEqual([
    ["DAY", 20, 20],
    ["Vectors", 60, 60],
  ]);
});

it("reads a page turned on its side as it is seen", async () => {
  const read = await pdfText(pdf([[20, 80, "DAY"]], "/Rotate 90"), inNode);
  expect(read.ok && [Math.round(read.boxes[0].x), Math.round(read.boxes[0].y)]).toEqual([80, 20]);
});

it("says why there are no words", async () => {
  expect(await pdfText(pdf([]), inNode)).toEqual({ ok: false, problem: "no_text" });
  const junk = new TextEncoder().encode("%PDF-1.4 nothing here");
  expect(await pdfText(junk, inNode)).toEqual({ ok: false, problem: "broken" });
});
