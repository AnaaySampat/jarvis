/**
 * Reading a task's outcome: the helpers that classify host task events/statuses and
 * turn a terminal one into a ToolResult. Completion is only ever `ok` when the host
 * reports the succeeded state AND a passed receipt naming verified evidence.
 */

import type { ToolResult } from "../../types";
import { objectOf } from "./envelope";

/** Only embedded raster images from the signed task result may enter chat.
 * External URLs and active image formats must never turn a screenshot into a
 * request to a third party or executable content. */
export function screenshotArtifacts(value: unknown): Array<{ id: string; image: string }> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap((entry) => {
    const id = typeof entry?.id === "string" ? entry.id : "";
    const image = typeof entry?.data_url === "string" ? entry.data_url : "";
    return entry?.kind === "image" &&
      id &&
      id.length <= 256 &&
      image.length <= 8 * 1024 * 1024 &&
      /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)
      ? [{ id, image }]
      : [];
  });
}

export function stateOf(data: unknown): string {
  const state = objectOf(data)?.state;
  return typeof state === "string" ? state.toLowerCase() : "";
}

export function kindOf(data: unknown): string {
  const d = objectOf(data);
  const kind = d?.kind ?? d?.type ?? d?.event;
  return typeof kind === "string" ? kind.toLowerCase() : "";
}

export function eventPayload(data: unknown): unknown {
  const d = objectOf(data);
  if (!d) return data;
  if ("data" in d) return d.data;
  if ("payload" in d) return d.payload;
  return data;
}

export function isTerminalState(state: string): boolean {
  return ["succeeded", "failed", "cancelled"].includes(state);
}

export function isTerminalKind(kind: string): boolean {
  return ["terminal", "succeeded", "failed", "cancelled", "task.terminal"].includes(kind);
}

function verifiedTerminalProof(data: Record<string, unknown>): Record<string, unknown> | null {
  const proof = objectOf(data.proof);
  if (!proof || proof.passed !== true || !Array.isArray(proof.evidence_ids)) return null;
  const evidenceIds = proof.evidence_ids;
  if (
    evidenceIds.length === 0 ||
    evidenceIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 256)
  ) {
    return null;
  }
  return proof;
}

export function terminalResult(data: unknown): ToolResult {
  const d = objectOf(data) ?? {};
  const state = typeof d.state === "string" ? d.state.toLowerCase() : "";
  const stopped = state === "cancelled" || Boolean(d.stopped);
  const proof = verifiedTerminalProof(d);
  // A host's boolean claim is not proof. Only the succeeded state plus a passed
  // receipt naming at least one verified evidence record can complete the task.
  const ok = !stopped && state === "succeeded" && proof !== null;
  const claimedSummary = typeof d.summary === "string" ? d.summary.trim() : "";
  const summary =
    ((ok || state === "failed" || stopped) && claimedSummary) ||
    (stopped
      ? "Stopped on the PC, sir."
      : ok
        ? "Done on your PC, sir."
        : "I couldn't verify completion of that PC task, sir.");
  // What the PC's agent noted (its sources, for research) — shown when it hands back.
  const findings = Array.isArray(d.findings)
    ? d.findings.filter((f): f is string => typeof f === "string" && f.trim() !== "")
    : [];
  return {
    ok,
    summary,
    data: {
      ...(proof ? { proof } : {}),
      findings,
      artifacts: Array.isArray(d.artifacts) ? d.artifacts : [],
      completed: Array.isArray(d.completed) ? d.completed : [],
      remaining: Array.isArray(d.remaining) ? d.remaining : [],
    },
    error: ok
      ? undefined
      : typeof d.error_code === "string"
        ? d.error_code
        : state === "succeeded"
          ? "unverified_success"
          : d.status === "unverified"
            ? "unverified"
            : state || "unverified_failure",
  };
}
