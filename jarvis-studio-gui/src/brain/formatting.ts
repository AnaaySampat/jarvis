/**
 * Presentation helpers shared by the chat renderer and text-to-speech.
 *
 * The model is allowed to use normal Markdown for a readable transcript, but a
 * speech engine should receive the words, not Markdown punctuation. Keeping the
 * parsing here means the visible and spoken versions cannot drift apart.
 *
 * The parsing is Rust: `core/src/content/formatting.rs`. This module is its typed face.
 */

import { coreCall } from "./core";

export type InlineMarkdownSegment =
  | { kind: "text"; content: string }
  | { kind: "bold"; content: string }
  | { kind: "boldItalic"; content: string };

/**
 * Split the small, safe Markdown subset that JARVIS renders inline. We only need
 * emphasis here; structured [CHART]/[TABLE] blocks are handled by
 * ResponseRenderer itself. No HTML is ever interpreted.
 */
export function inlineMarkdownSegments(text: string): InlineMarkdownSegment[] {
  return coreCall("content.inline_markdown_segments", text ?? "");
}

export type TextBlock =
  { kind: "text"; content: string } | { kind: "table"; header: string[]; rows: string[][] };

/**
 * Split GitHub-style pipe tables (a header row, a `|---|:--:|` divider, body rows) out of
 * a reply. Models write them for any comparison, and shown raw they were rows of pipes.
 */
export function splitMarkdownTables(text: string): TextBlock[] {
  return coreCall("content.split_markdown_tables", text ?? "");
}

export type DocBlock =
  | TextBlock
  | { kind: "heading"; level: number; content: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; content: string }
  | { kind: "code"; content: string }
  | { kind: "rule" };

/**
 * A document artifact's Markdown as blocks: the subset artifacts.ts asks the writer for
 * (headings, paragraphs, lists, quotes, code blocks, rules, tables, **bold**). Nested
 * lists come out flat. Rendered by React, so nothing in it can become HTML.
 */
export function documentBlocks(text: string): DocBlock[] {
  return coreCall("content.document_blocks", text ?? "");
}

/** Remove common Markdown decoration before sending a reply to TTS. */
export function stripMarkdownForSpeech(text: string): string {
  return coreCall("content.strip_markdown_for_speech", text ?? "");
}
