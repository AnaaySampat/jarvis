/* Where one request's time went, measured on the device. Release builds keep the
 * WebView console out of logcat, so the Tasks sheet shows these instead. */
import type { ToolMetrics } from "./toolMetrics";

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
}

/** "3.9 s — silence 1.4 · speech-to-text 0.5 · model 1.6 (2 calls) · …" for one request. */
export function timingLine(m: TurnMarks, metrics?: ToolMetrics): string {
  const s = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1);
  const silence = m.heardAt ? (m.silenceMs ?? 0) : 0;
  const from = m.heardAt ? m.heardAt - silence : m.sentAt;
  const total = (m.speakingAt ?? m.answeredAt) - from;
  const answer = m.answeredAt - m.sentAt;
  const model = metrics?.choosing_ms ?? 0;
  const tools = metrics?.executing_ms ?? 0;
  const review = metrics?.verifying_ms ?? 0;
  const calls = metrics?.model_requests ?? 0;
  // Fallbacks and hedges are rate-limit trouble: the usual reason one action takes 20 s.
  const n = (k: number, one: string, many = `${one}s`) =>
    k ? `, ${k} ${k === 1 ? one : many}` : "";
  const extra =
    n(metrics?.fallbacks ?? 0, "fallback") +
    n(metrics?.hedges ?? 0, "hedge") +
    n(metrics?.rechecks ?? 0, "recheck") +
    n(metrics?.empty_retries ?? 0, "empty retry", "empty retries");
  const parts = [
    m.heardAt && silence ? `silence ${s(silence)}` : "",
    m.heardAt && m.transcribedAt ? `speech-to-text ${s(m.transcribedAt - m.heardAt)}` : "",
    metrics ? `model ${s(model)} (${calls} call${calls === 1 ? "" : "s"}${extra})` : "",
    metrics && tools ? `tools ${s(tools)}` : "",
    metrics && review ? `review ${s(review)}` : "",
    `other ${s(answer - (metrics ? model + tools + review : 0))}`,
    m.speakingAt ? `voice ${s(m.speakingAt - m.answeredAt)}` : "",
  ].filter(Boolean);
  const said = m.text.length > 32 ? `${m.text.slice(0, 31)}…` : m.text;
  const tried = metrics?.attempts?.length ? ` — tried: ${metrics.attempts.join("; ")}` : "";
  return `“${said}” ${s(total)} s — ${parts.join(" · ")}${tried}`;
}
