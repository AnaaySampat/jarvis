/* Where one request's time went, measured on the device. Release builds keep the
 * WebView console out of logcat, so the Tasks sheet shows these instead. */
import type { ToolMetrics } from "./toolMetrics";
import { coreCall } from "./core";

export interface TurnMarks {
  text: string;
  /** Voice only: end of speech was detected (after `silenceMs` of quiet). */
  heardAt?: number;
  transcribedAt?: number;
  silenceMs?: number;
  sentAt: number;
  answeredAt: number;
  /** Speech was asked to start (absent when muted or typed with no reply). */
  speakingAt?: number;
  /** Said in the follow-up window after a spoken reply (conversation mode). */
  followUp?: boolean;
  /** Said over a reply being read, which it cut off (barge-in, hands-free with earbuds). */
  cutIn?: boolean;
}

/** "3.9 s — silence 1.4 · speech-to-text 0.5 · model 1.6 (2 calls) · …" for one request.
 * The formatting is Rust: `core/src/tools/perf.rs`. */
export function timingLine(m: TurnMarks, metrics?: ToolMetrics): string {
  return coreCall("tools.timing_line", m, metrics ?? null);
}
