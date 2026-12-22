/** Version 1 matches Windows agent_results.py. Never forward arbitrary tool data.
 * The projection is Rust (`core/src/tools/results.rs`); ids and randomness stay here. */
import type { ToolResult } from "./types";
import { coreCall } from "./core";

export type ResultStatus = "succeeded" | "partial" | "failed" | "blocked" | "unverified";
export interface Evidence {
  id: string;
  kind: string;
  source: string;
  detail: string;
}
export interface Artifact {
  uri: string;
  kind?: string;
}
export interface AgentResult {
  version: 1;
  result_id: string;
  status: ResultStatus;
  ok: boolean;
  summary: string;
  findings: string[];
  artifacts: Artifact[];
  completed: string[];
  remaining: string[];
  evidence: Evidence[];
}

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const resultId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`;

/** The readback check, flattened for the core: `JSON.stringify` and `hasOwn` are asked
 * here, the comparison is Rust. */
function checkFacts(check: NonNullable<ToolResult["verification"]>) {
  const expected = check.expected ?? {};
  const observed = check.observed;
  return {
    verified: check.status === "verified",
    unverified: check.status === "unverified",
    method: typeof check.method === "string" ? check.method : null,
    methodText: String(check.method),
    hasExpectation: Boolean(check.expected && Object.keys(check.expected).length && observed),
    pairs: Object.entries(expected).map(([key, value]) => ({
      defined: value !== undefined,
      observedHasKey: Boolean(observed) && Object.hasOwn(observed!, key),
      expected: JSON.stringify(value) ?? null,
      observed: JSON.stringify(observed?.[key]) ?? null,
    })),
    observedJson: String(JSON.stringify(observed)),
  };
}

/** Normalize one tool result into the validated handover (`core/src/tools/results.rs`). */
export function agentResult(r: ToolResult, task = "", tool = ""): AgentResult {
  const data = object(r.data);
  const proof = object(data.proof);
  return coreCall("tools.agent_result", {
    ok: r.ok,
    summary: r.summary,
    error: typeof r.error === "string" ? r.error : null,
    needsApproval: Boolean(r.needsApproval),
    // Only what the projection reads of `data`; the rest never crosses over.
    data: {
      verificationReceipt:
        typeof data.verificationReceipt === "string" ? data.verificationReceipt : null,
      proofPassed: proof.passed === true,
      proofEvidenceIds: proof.evidence_ids ?? null,
      acted: data.acted === true,
      sent: typeof data.sent === "boolean" ? data.sent : null,
      artifacts: data.artifacts ?? null,
      findings: data.findings ?? null,
      sources: data.sources ?? null,
      content: data.content ?? null,
      text: data.text ?? null,
      answer: data.answer ?? null,
      completed: data.completed ?? null,
      remaining: data.remaining ?? null,
    },
    verification: r.verification ? checkFacts(r.verification) : null,
    task,
    tool,
    resultId: resultId(),
    evidenceId: resultId(),
  });
}

/** A file that is in the chat and waits for the user's own Send. Its receipt is "unverified"
 *  because nothing was sent, not because the outcome is unknown: the attaching has evidence. */
export function attachedNotSent(r: AgentResult | undefined): boolean {
  return r?.status === "unverified" && r.evidence.some((e) => e.source === "send_message");
}

export function modelToolResult(r: ToolResult, task: string, tool: string): AgentResult {
  const { ok, summary, ...details } = r.result ?? agentResult(r, task, tool);
  return { ok, summary, ...details };
}
