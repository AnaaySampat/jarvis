/**
 * Files on hand for "send this to my PC" (devices-v1, `devices` `send_to_pc`), memory only:
 *
 * - the files the user attached in this chat (useChatTurns `sendUpload` records each one),
 * - the files that came from the PC (deviceLink.ts records each one it saved),
 *
 * each kept for KEEP_MS, newest first. A file is named by its name, never by a path: what
 * the model passes is looked up here, and nothing outside these lists can be sent.
 */

export const KEEP_MS = 30 * 60_000;
const KEEP_COUNT = 10;

export interface ChatFile {
  name: string;
  /** The bytes, read when the file is sent. */
  blob: Blob;
  at: number;
}

export interface ReceivedFile {
  /** The name it was saved under in Download/JARVIS. */
  name: string;
  /** Native's copy in the Outbox, for a WhatsApp send (Outbox.find). */
  outboxPath: string;
  bytes: number;
  mediaType: string;
  at: number;
}

let chat: ChatFile[] = [];
let received: ReceivedFile[] = [];

function fresh<T extends { at: number }>(list: T[], now: number): T[] {
  return list.filter((f) => now - f.at < KEEP_MS).slice(0, KEEP_COUNT);
}

/** A file the user attached in the chat. */
export function rememberChatFile(name: string, blob: Blob, now = Date.now()): void {
  if (!name || !blob) return;
  chat = fresh([{ name, blob, at: now }, ...chat.filter((f) => f.name !== name)], now);
}

/** A file saved from the PC. */
export function rememberReceived(file: Omit<ReceivedFile, "at">, now = Date.now()): void {
  received = fresh([{ ...file, at: now }, ...received.filter((f) => f.name !== file.name)], now);
}

function pick<T extends { name: string; at: number }>(list: T[], ref: string): T | undefined {
  const want = ref.trim().toLowerCase();
  if (!want) return undefined;
  if (want === "this" || want === "it" || want === "that") return list[0];
  return (
    list.find((f) => f.name.toLowerCase() === want) ??
    list.find((f) => f.name.toLowerCase().replace(/\.[^.]+$/, "") === want)
  );
}

/** The chat file `ref` names ("this" is the newest), or none. */
export function chatFile(ref: string, now = Date.now()): ChatFile | undefined {
  chat = fresh(chat, now);
  return pick(chat, ref);
}

/** The file from the PC `ref` names ("this" is the newest), or none. */
export function receivedFile(ref: string, now = Date.now()): ReceivedFile | undefined {
  received = fresh(received, now);
  return pick(received, ref);
}

/** Tests. */
export function forgetFiles(): void {
  chat = [];
  received = [];
}
