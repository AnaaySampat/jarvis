/**
 * `check_action_outcome` for one turn's workflow: a late native receipt updates the
 * original result (and its chat row) in place. It never resubmits the action.
 */

import type { ToolResult } from "../types";
import type { DispatchDeps } from "../tools/dispatch";
import { agentResult } from "../results";
import type { Workflow, WorkflowJournal } from "../workflow";
import { reconcileToolActivity } from "../toolActivity";
import type { ActivityEntry } from "./state";

export interface ReconcileContext {
  journal: WorkflowJournal;
  run: Workflow;
  /** The caller's deps, not the turn's scoped copy. */
  deps: DispatchDeps;
  objective: string;
  executionResults: ToolResult[];
  resultActivities: Map<string, ActivityEntry>;
}

/** Where to look for an action JARVIS has no receipt to check: the MCP server it ran on
 *  (an MCP add_note was sent to "the phone", device run 2026-12-18), else the phone. */
function placeToCheck(tool: string | undefined, result: ToolResult | undefined): string {
  const server = (result?.data as { mcp_server?: unknown } | undefined)?.mcp_server;
  if (typeof server === "string" && server.trim()) return server.trim();
  if (tool === "mcp_tool") return "the MCP server it ran on";
  return tool ? "the phone" : "whether it happened";
}

export function outcomeReconciler(ctx: ReconcileContext): (id: string) => Promise<ToolResult> {
  const { journal, run, deps, objective, executionResults, resultActivities } = ctx;
  return async (id: string): Promise<ToolResult> => {
    if (run.state !== "running") {
      if (journal.isLive(run.id))
        return { ok: false, summary: "A continuation is running; check its current receipts." };
      const saved = journal.list().find((item) => item.id === run.id);
      if (saved) Object.assign(run, saved);
    }
    const operation = run.operations?.find((op) => op.resultId === id);
    const original = run.results.find((r) => r.result_id === id);
    if (!operation?.nativeOutcomeId || !original || !deps.platform?.reconcileOutcome)
      return {
        ok: false,
        error: "no_native_receipt",
        summary: `There's no record of that one I can check, sir. Check ${placeToCheck(
          operation?.tool,
          executionResults.find((r) => r.result?.result_id === id),
        )} before trying it again.`,
        note: "No checkable native receipt exists for that result_id in this workflow.",
      };
    if (original.status !== "unverified")
      return {
        ok: true,
        summary: `Recorded action outcome: ${original.status}. ${original.summary}`,
      };
    const execution = executionResults.find((r) => r.result?.result_id === id);
    const actual = execution?.reconcileOutcome
      ? await execution.reconcileOutcome()
      : await deps.platform.reconcileOutcome(operation.nativeOutcomeId);
    if (run.state !== "running" && journal.isLive(run.id))
      return { ok: false, summary: "A continuation is running; check its current receipts." };
    if (run.state !== "running") {
      const saved = journal.list().find((item) => item.id === run.id);
      if (saved) Object.assign(run, saved);
    }
    const current = run.results.find((r) => r.result_id === id)!;
    if (current.status !== "unverified")
      return {
        ok: true,
        summary: `Recorded action outcome: ${current.status}. ${current.summary}`,
      };
    const verified = agentResult(actual, original.remaining[0] ?? objective, operation.tool);
    verified.result_id = original.result_id;
    if (verified.status === "unverified")
      verified.completed = [...new Set([...original.completed, ...verified.completed])];
    const index = run.results.findIndex((r) => r.result_id === id);
    const previous = run.results[index]!;
    const previousReason = run.reason;
    run.results[index] = verified;
    if (run.state === "suspended")
      run.reason =
        verified.status === "unverified"
          ? "The phone still hasn't confirmed this action. Check it before retrying."
          : "The phone replied after the chat ended. Its action result is updated; the full task still needs review.";
    try {
      journal.save(run);
    } catch (error) {
      run.results[index] = previous;
      run.reason = previousReason;
      throw error;
    }
    if (execution) {
      execution.result = verified;
      execution.ok = verified.ok;
      execution.summary = verified.summary;
      execution.error = actual.error;
      execution.verification = actual.verification;
      execution.nativeOutcomeId =
        verified.status === "unverified" ? operation.nativeOutcomeId : undefined;
    }
    const activity = resultActivities.get(id);
    if (activity)
      reconcileToolActivity(deps.onToolActivity, activity.context, verified, activity.started);
    return {
      ok: true,
      summary: `Original action outcome: ${verified.status}. ${verified.summary}`,
      data: {
        findings: [
          `Original result: ${id}`,
          `Action outcome: ${verified.status}`,
          verified.summary,
        ],
      },
    };
  };
}
