/**
 * Handlers for the workflow-facing tools: receipts and stored results, consulting
 * another agent, requesting a permission, and artifacts (model-written pages/files).
 */

import { chatOverLadder } from "../../ask";
import { editArtifact, makeArtifact } from "../../artifacts";
import type { Handler } from "./shared";

export const checkActionOutcome: Handler = (spec, deps) =>
  deps.reconcileActionOutcome
    ? deps.reconcileActionOutcome(String(spec.result_id ?? ""))
    : {
        ok: false,
        error: "native_outcome_unknown",
        summary: "No native receipt is available for this action. Check the phone before retrying.",
      };

export const requestToolAccess: Handler = (spec, { platform }) =>
  platform.requestToolAccess
    ? platform.requestToolAccess(String(spec.tool ?? ""))
    : {
        ok: false,
        error: "capability_unavailable",
        summary: "Permission setup is available only in the Android app.",
      };

export const readAgentResult: Handler = (spec, deps) => {
  const result = deps.readAgentResult?.(String(spec.result_id ?? ""));
  return result
    ? {
        ok: true,
        summary: "Stored result found.",
        data: { findings: [JSON.stringify(result)] },
      }
    : { ok: false, summary: "No such result in this workflow." };
};

export const consultAgent: Handler = (spec, deps) =>
  deps.consultAgent
    ? deps.consultAgent(String(spec.agent ?? ""), String(spec.question ?? ""), deps.toolActivity)
    : { ok: false, error: "blocked", summary: "Consultation is unavailable in this request." };

export const artifact: Handler = (spec, deps) =>
  makeArtifact(
    {
      kind: String(spec.kind ?? ""),
      title: String(spec.title ?? ""),
      request: String(spec.request ?? ""),
      language: String(spec.language ?? ""),
      editId: String(spec.edit_id ?? ""),
    },
    async (messages) => {
      // The model that answered ("gemini-3.8-flash ok 4.2s"), so a cut-off names it: one
      // that came back cut off after 4.2 s on the phone (2026-12-18) had no route on record.
      let model = "";
      const r = await chatOverLadder(messages, [], deps.config, deps.onFallback, {
        longWrite: true,
        timeoutMs: 150_000,
        signal: deps.signal,
        onAttempt: (line) => {
          model = line.split(" ")[0] ?? "";
        },
      });
      // A half page saved as "Made" would be a claim the result doesn't back (rule 3).
      if (r.cutOff)
        throw new Error(`the model${model ? ` (${model})` : ""} ran out of room before the end`);
      return r.text ?? "";
    },
  );

export const editArtifactTool: Handler = (spec) =>
  editArtifact({
    action: String(spec.do ?? ""),
    id: String(spec.id ?? ""),
    find: String(spec.find ?? ""),
    text: String(spec.text ?? ""),
    from: Number(spec.from ?? 0),
  });
