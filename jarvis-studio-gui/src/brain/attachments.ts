/* A file the user attached for JARVIS to read: a PDF (sent to Gemini as the document
 * itself) or plain text (read on the phone, any model). Its contents are someone's data,
 * never the user's request: index.ts puts them in their own labelled note, so they can't
 * become the objective, pick tools, or count as the user's words in history.
 * The decisions are Rust: `core/src/content/attachments.rs`. */

import { coreCall } from "./core";

export interface AttachedFile {
  name: string;
  kind: "pdf" | "text";
  /** pdf: the file, base64. */
  data?: string;
  /** text: what was read, up to TEXT_CAP characters. */
  text?: string;
  truncated?: boolean;
}

/** About 5,000 tokens: enough for notes and short documents, small enough for free tiers. */
export const TEXT_CAP = 20_000;
/** Gemini takes inline documents up to 20 MB per request; base64 adds a third. */
export const PDF_CAP = 10 * 1024 * 1024;

/** By extension first: Android often reports .md and .csv as application/octet-stream. */
export function fileKind(name: string, type = ""): "image" | "pdf" | "text" | null {
  return coreCall("content.file_kind", name, type);
}

export function textFile(name: string, raw: string): AttachedFile {
  return coreCall("content.text_file", name, raw, TEXT_CAP);
}

/** The note the model gets beside the request (a system message, like saved-work receipts). */
export function fileNote(file: AttachedFile): string {
  // The note never reads a PDF's bytes: leave them out of the call.
  const { name, kind, text, truncated } = file;
  return coreCall("content.file_note", { name, kind, text, truncated }, TEXT_CAP);
}
