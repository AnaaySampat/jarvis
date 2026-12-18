/* Artifacts: web pages, documents and code that JARVIS makes for the user to open, keep and
 * share (the make_artifact tool). The chat model writes only a brief; a second model call
 * writes the content. So a page's code never rides in a tool call's JSON (where escaping a
 * long HTML file is where providers fail) or in the history that is resent every turn.
 * A page runs only in ArtifactViewer.kt, a WebView with no bridge to JARVIS, never in the
 * app's own WebView (docs/SECURITY.md).
 *
 * The pure parts (the writer's prompt, cleaning its reply, receipts, file names, the
 * viewer's error bar) are Rust: `core/src/content/artifacts.rs`. Storage, the model call
 * and the printable HTML stay here: `documentHtml` must draw exactly the blocks the app
 * shows, and that parser (formatting.ts) stays TypeScript for the chat renderer. */

import type { ChatMessage, ToolResult } from "./types";
import { coreCall } from "./core";
import { documentBlocks, inlineMarkdownSegments } from "./formatting";

export type ArtifactKind = "page" | "doc" | "code";
const KINDS: ArtifactKind[] = ["page", "doc", "code"];

export interface Artifact {
  id: string;
  title: string;
  kind: ArtifactKind;
  /** code only: the language it is written in. */
  language?: string;
  content: string;
  created: number;
  updated: number;
  /** What edits and restores replaced, oldest first. The current version isn't in it. */
  versions?: ArtifactVersion[];
}

export type ArtifactVersion = Pick<Artifact, "title" | "kind" | "language" | "content" | "updated">;

/** Far more than one model reply holds; stops a runaway reply from filling storage. */
export const MAX_CONTENT = 400_000;
/** ponytail: the last 20 versions are kept and older ones drop off. Even at the content cap
 *  that's ~8 MB for one artifact, which IndexedDB holds; keep more if anyone misses one. */
export const MAX_VERSIONS = 20;

/** The history once `a` is replaced: its versions plus `a` as it is now. */
function withPast(a: Artifact): ArtifactVersion[] {
  const now: ArtifactVersion = {
    title: a.title,
    kind: a.kind,
    ...(a.language ? { language: a.language } : {}),
    content: a.content,
    updated: a.updated,
  };
  return [...(a.versions ?? []), now].slice(-MAX_VERSIONS);
}

// ── Storage: IndexedDB, not localStorage, whose ~5 MB the chats already live in ──

const DB_NAME = "jarvis-artifacts";
const STORE = "artifacts";
/** Without IndexedDB (tests): kept for this session only. */
const memoryStore = new Map<string, Artifact>();
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === "undefined") return null;
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((error: unknown) => {
    dbPromise = null; // try again next time rather than failing for the whole session
    throw error;
  });
  return dbPromise;
}

async function inStore<T>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb()!;
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = op(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
  });
}

/** Fired on `globalThis` with the id whenever one is saved, so an open editor shows a
 *  change JARVIS just made. */
export const ARTIFACT_SAVED = "jarvis-artifact-saved";

export async function saveArtifact(artifact: Artifact): Promise<void> {
  if (!openDb()) memoryStore.set(artifact.id, artifact);
  else await inStore("readwrite", (s) => s.put(artifact));
  globalThis.dispatchEvent?.(new CustomEvent(ARTIFACT_SAVED, { detail: artifact.id }));
}

export async function getArtifact(id: string): Promise<Artifact | undefined> {
  if (!openDb()) return memoryStore.get(id);
  return (await inStore("readonly", (s) => s.get(id))) as Artifact | undefined;
}

/** Newest first. */
export async function listArtifacts(): Promise<Artifact[]> {
  const all = openDb()
    ? ((await inStore("readonly", (s) => s.getAll())) as Artifact[])
    : [...memoryStore.values()];
  return all.sort((a, b) => b.updated - a.updated);
}

export async function deleteArtifact(id: string): Promise<void> {
  if (!openDb()) memoryStore.delete(id);
  else await inStore("readwrite", (s) => s.delete(id));
}

// ── Writing one ──

const NOUN: Record<ArtifactKind, string> = { page: "web page", doc: "document", code: "code" };

/** The two messages for the model call that writes (or rewrites) an artifact. */
export function writerMessages(
  kind: ArtifactKind,
  title: string,
  request: string,
  language: string,
  current?: string,
): ChatMessage[] {
  return coreCall("content.writer_messages", kind, title, request, language, current ?? null);
}

/** The content out of a model's reply: without a Markdown fence around it or chatter about it. */
export function cleanOutput(kind: ArtifactKind, text: string): string {
  return coreCall("content.clean_output", kind, text ?? "");
}

/** The receipt keeps the id in a fixed place: the model passes it back as edit_id, and a
 *  restored chat finds its cards by it (useChatActivity). */
function receipt(a: Artifact, changed: boolean): string {
  return coreCall("content.artifact_receipt", a.kind, a.language ?? "", a.title, a.id, changed);
}

export function artifactIdIn(summary: string): string | undefined {
  return receiptOf(summary)?.id;
}

/** The artifact a receipt names: its title from the receipt too, since an edit's call may
 *  leave the title out. */
export function receiptOf(summary: string): { id: string; title: string } | undefined {
  return coreCall<{ id: string; title: string } | null>("content.receipt_of", summary) ?? undefined;
}

export interface ArtifactRequest {
  kind: string;
  title: string;
  request: string;
  language: string;
  editId: string;
}

/** The make_artifact tool. `write` is one model call (dispatch passes the route ladder). */
export async function makeArtifact(
  ask: ArtifactRequest,
  write: (messages: ChatMessage[]) => Promise<string>,
  now = Date.now(),
): Promise<ToolResult> {
  const editId = ask.editId.trim().replace(/^artifact\s+/i, "");
  const old = editId ? await getArtifact(editId) : undefined;
  if (editId && !old) {
    return {
      ok: false,
      error: "not_found",
      summary: `There's no artifact ${editId} on this phone any more: it may have been deleted.`,
    };
  }
  const kind = KINDS.find((k) => k === ask.kind) ?? old?.kind;
  if (!kind) {
    return {
      ok: false,
      error: "invalid_args",
      summary: "Say whether to make a web page, a document or code.",
    };
  }
  const request = ask.request.trim();
  if (!request) return { ok: false, error: "invalid_args", summary: "What should it be?" };
  const title = ask.title.trim() || old?.title || "Untitled";
  const language = kind === "code" ? ask.language.trim() || old?.language || "" : "";

  let content: string;
  try {
    content = cleanOutput(
      kind,
      await write(writerMessages(kind, title, request, language, old?.content)),
    );
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).trim();
    // A sentence of its own: "…before the end The rest of that request didn't run." read
    // as one on the phone (device run 2026-12-18).
    const said = /[.!?…]$/.test(why) ? why : `${why}.`;
    return { ok: false, error: "model_failed", summary: `I couldn't write it: ${said}` };
  }
  if (!content || (kind === "page" && !/<[a-z!]/i.test(content))) {
    return {
      ok: false,
      error: "empty_output",
      summary: `The ${NOUN[kind]} came back empty, so nothing was saved.`,
    };
  }
  if (content.length > MAX_CONTENT) {
    return {
      ok: false,
      error: "too_long",
      summary: `The ${NOUN[kind]} came back too long to keep, so nothing was saved.`,
    };
  }

  const artifact: Artifact = {
    id: old?.id ?? `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title,
    kind,
    ...(language ? { language } : {}),
    content,
    created: old?.created ?? now,
    updated: now,
    ...(old ? { versions: withPast(old) } : {}),
  };
  try {
    await saveArtifact(artifact);
  } catch {
    return {
      ok: false,
      error: "storage_failed",
      summary: "I wrote it, but it couldn't be saved on this phone.",
    };
  }
  return {
    ok: true,
    summary: receipt(artifact, Boolean(old)),
    data: { artifact: { id: artifact.id, title, kind } },
  };
}

// ── The editor: changing one in place, by the user (ArtifactSheet) or by JARVIS ──

/** The one open on screen (ArtifactSheet): what edit_artifact changes when given no id. */
let onScreen: string | null = null;

/** Mark `id` as open on screen; the returned function un-marks it (a useEffect cleanup). */
export function showOnScreen(id: string): () => void {
  onScreen = id;
  return () => {
    if (onScreen === id) onScreen = null;
  };
}

/** `a` with new content, saved as a new version: the one it replaces joins the history. */
async function saveContent(a: Artifact, content: string, now: number): Promise<ToolResult> {
  if (content === a.content)
    return { ok: false, error: "no_change", summary: "That leaves it as it was: nothing changed." };
  if (!content.trim())
    return {
      ok: false,
      error: "empty_output",
      summary: "That would leave it empty, so nothing was saved.",
    };
  if (content.length > MAX_CONTENT)
    return {
      ok: false,
      error: "too_long",
      summary: "That makes it too long to keep, so nothing was saved.",
    };
  const next: Artifact = { ...a, content, updated: now, versions: withPast(a) };
  try {
    await saveArtifact(next);
  } catch {
    return { ok: false, error: "storage_failed", summary: "It couldn't be saved on this phone." };
  }
  return {
    ok: true,
    summary: receipt(next, true),
    data: { artifact: { id: a.id, title: a.title, kind: a.kind } },
  };
}

/** The user's own edit (ArtifactSheet's Save). Read fresh, so a change JARVIS made while
 *  they typed becomes the version theirs replaces, kept in the history, not lost. */
export async function saveDraft(
  id: string,
  content: string,
  now = Date.now(),
): Promise<ToolResult> {
  const a = await getArtifact(id);
  if (!a) return { ok: false, error: "not_found", summary: "It was deleted." };
  return saveContent(a, content, now);
}

/** How much of one a read hands the model: ~3k tokens, against free-tier per-minute caps. */
export const READ_CAP = 12_000;

export interface EditRequest {
  action: string;
  id: string;
  find: string;
  text: string;
  from: number;
}

/** The edit_artifact tool: the editor JARVIS drives. It reads one (the chat model never
 *  saw the text: a writer call made it), or changes one exact part of it in place. No
 *  writer call, so it's quick and the rest stays word for word. */
export async function editArtifact(ask: EditRequest, now = Date.now()): Promise<ToolResult> {
  const id = ask.id.trim().replace(/^artifact\s+/i, "") || onScreen;
  if (!id) {
    return {
      ok: false,
      error: "invalid_args",
      summary: "Which one? Give its id from when it was made, or ask the user to open it.",
    };
  }
  const a = await getArtifact(id);
  if (!a) {
    return {
      ok: false,
      error: "not_found",
      summary: `There's no artifact ${id} on this phone any more: it may have been deleted.`,
    };
  }
  if (ask.action === "read") {
    const from = Math.min(Math.max(0, Math.floor(Number(ask.from) || 0)), a.content.length);
    const part = a.content.slice(from, from + READ_CAP);
    const end = from + part.length;
    return {
      ok: true,
      summary:
        `The ${NOUN[a.kind]} "${a.title}" (id ${a.id}): characters ${from}-${end} of ${a.content.length}.` +
        (end < a.content.length ? ` To read on, call again with from=${end}.` : ""),
      data: { content: part },
    };
  }
  if (ask.action !== "change")
    return { ok: false, error: "invalid_args", summary: "Say read or change." };
  const edited = coreCall<{ Ok?: string; Err?: string }>(
    "content.apply_edit",
    a.content,
    ask.find,
    ask.text,
  );
  if (edited.Ok === undefined)
    return { ok: false, error: "no_match", summary: edited.Err ?? "That change couldn't be made." };
  return saveContent(a, edited.Ok, now);
}

/** Make an earlier version current again. The one it replaces joins the history, so
 *  restoring loses nothing and can itself be undone. */
export async function restoreVersion(
  id: string,
  index: number,
  now = Date.now(),
): Promise<Artifact | undefined> {
  const a = await getArtifact(id);
  const v = a?.versions?.[index];
  if (!a || !v) return undefined;
  const restored: Artifact = {
    id: a.id,
    created: a.created,
    ...v,
    updated: now,
    versions: withPast(a),
  };
  await saveArtifact(restored);
  return restored;
}

// ── Opening, sharing and printing one ──

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const inlineHtml = (s: string) =>
  inlineMarkdownSegments(s)
    .map((p) =>
      p.kind === "bold"
        ? `<strong>${escapeHtml(p.content)}</strong>`
        : p.kind === "code"
          ? `<code>${escapeHtml(p.content)}</code>`
          : p.kind === "boldItalic"
            ? `<strong><em>${escapeHtml(p.content)}</em></strong>`
            : escapeHtml(p.content),
    )
    .join("");

const PRINT_CSS =
  "@page{margin:18mm 16mm}body{font:11pt/1.55 Georgia,'Noto Serif',serif;color:#111}" +
  "h1,h2,h3,h4,h5,h6{font-family:Helvetica,Arial,sans-serif;break-after:avoid}" +
  "h1{font-size:20pt;margin:0 0 10pt}h2{font-size:15pt;margin:16pt 0 6pt}" +
  "h3,h4,h5,h6{font-size:12pt;margin:12pt 0 4pt}p,li,blockquote{white-space:pre-line}" +
  "blockquote{margin:0 0 8pt;padding-left:10pt;border-left:3px solid #999;color:#444}" +
  "pre{font:9.5pt/1.45 'Courier New',monospace;background:#f4f4f4;padding:8pt;" +
  "white-space:pre-wrap;break-inside:avoid}table{border-collapse:collapse;margin:0 0 10pt}" +
  "th,td{border:1px solid #bbb;padding:4pt 8pt;text-align:left}th{background:#eee}" +
  "hr{border:0;border-top:1px solid #bbb}";

/** A document as a printable page, for Save as PDF: the blocks the app shows, every bit
 *  of text escaped. */
export function documentHtml(title: string, markdown: string): string {
  const body = documentBlocks(markdown)
    .map((b) => {
      if (b.kind === "heading") return `<h${b.level}>${inlineHtml(b.content)}</h${b.level}>`;
      if (b.kind === "list") {
        const tag = b.ordered ? "ol" : "ul";
        return `<${tag}>${b.items.map((i) => `<li>${inlineHtml(i)}</li>`).join("")}</${tag}>`;
      }
      if (b.kind === "quote") return `<blockquote>${inlineHtml(b.content)}</blockquote>`;
      if (b.kind === "code") return `<pre>${escapeHtml(b.content)}</pre>`;
      if (b.kind === "rule") return "<hr>";
      if (b.kind === "table") {
        const cells = (row: string[], tag: string) =>
          `<tr>${row.map((c) => `<${tag}>${inlineHtml(c)}</${tag}>`).join("")}</tr>`;
        return `<table><thead>${cells(b.header, "th")}</thead><tbody>${b.rows.map((r) => cells(r, "td")).join("")}</tbody></table>`;
      }
      return `<p>${inlineHtml(b.content)}</p>`;
    })
    .join("\n");
  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<style>${PRINT_CSS}</style></head><body>${body}</body></html>`
  );
}

export function fileName(a: Pick<Artifact, "title" | "kind" | "language">): string {
  return coreCall("content.artifact_file_name", {
    title: a.title,
    kind: a.kind,
    language: a.language,
  });
}

/** The page as the viewer runs it. After <head> or the doctype: a script ahead of the
 *  doctype would drop the page into quirks mode. */
export function runnablePage(html: string): string {
  return coreCall("content.runnable_page", html);
}
