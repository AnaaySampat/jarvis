/* The words of a PDF and where they stand on the page, for reading a timetable
 * (sheet: core `study.read_sheet`). pdf.js runs on the phone, so nothing is sent anywhere
 * and no model is asked. It is loaded only when a PDF is opened: it is larger than the rest
 * of the brain. It runs no scripts a PDF may carry (that needs its separate sandbox), and
 * nothing is drawn. */

/** One run of text; `y` grows downwards and the pages follow on. */
export interface TextBox {
  x: number;
  y: number;
  w: number;
  h: number;
  s: string;
}

export type PdfProblem = "locked" | "broken" | "no_text";

/** A timetable is a page or two: a book isn't read to find that out. */
const MAX_PAGES = 4;
const MAX_BOXES = 4_000;
const TIMEOUT_MS = 20_000;

async function pdfjs() {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!lib.GlobalWorkerOptions.workerSrc) {
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
    lib.GlobalWorkerOptions.workerSrc = worker.default;
  }
  return lib;
}

/** Every word with its place, or why there are none. `bytes` is handed over: pdf.js takes
 *  the buffer. */
export async function pdfText(
  bytes: Uint8Array,
  load: () => Promise<Awaited<ReturnType<typeof pdfjs>>> = pdfjs,
): Promise<{ ok: true; boxes: TextBox[] } | { ok: false; problem: PdfProblem }> {
  const lib = await load();
  const task = lib.getDocument({
    data: bytes,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: lib.VerbosityLevel.ERRORS,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error("too slow")), TIMEOUT_MS);
  });
  const read = async () => {
    const doc = await task.promise;
    const boxes: TextBox[] = [];
    let top = 0;
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const page = await doc.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      for (const item of items) {
        if (!("str" in item) || !item.str.trim() || boxes.length >= MAX_BOXES) continue;
        // Through the page's own turn and origin, so a rotated page reads upright.
        const [, , , , x, y] = lib.Util.transform(view.transform, item.transform);
        boxes.push({ x, y: top + y, w: item.width, h: item.height || 10, s: item.str });
      }
      top += view.height;
    }
    return boxes;
  };
  try {
    const boxes = await Promise.race([read(), late]);
    return boxes.length ? { ok: true, boxes } : { ok: false, problem: "no_text" };
  } catch (e) {
    const locked = (e as { name?: string } | null)?.name === "PasswordException";
    return { ok: false, problem: locked ? "locked" : "broken" };
  } finally {
    clearTimeout(timer);
    void task.destroy();
  }
}
