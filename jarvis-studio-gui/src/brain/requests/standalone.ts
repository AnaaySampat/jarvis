/**
 * One action run without a model turn (a direct command, a direct read, a picked PC
 * agent, executeAction): its own workflow, journaled before dispatch like any tool call.
 */

import type { ActionSpec, ToolResult } from "../types";
import { dispatch, type DispatchDeps } from "../tools/dispatch";
import { hasSideEffect, operationKey } from "../tools/operations";
import { agentResult } from "../results";
import { count } from "../toolMetrics";
import { activityToolName, toolActivity, reconcileToolActivity } from "../toolActivity";
import type { BrainContext } from "./context";

export async function standalone(
  ctx: BrainContext,
  spec: ActionSpec,
  deps: DispatchDeps,
  objective?: string,
  tool = spec.type,
): Promise<ToolResult> {
  const { journal, platform, recovery } = ctx;
  const run = journal.begin(objective ?? String(spec.goal ?? spec.prompt ?? spec.type));
  count(run.metrics, "direct_turns");
  const started = Date.now();
  const activity = toolActivity(activityToolName(spec), spec);
  let nativeOutcomeId: string | undefined;
  let nativeResultId: string | undefined;
  try {
    run.scope = {
      onlyTools: deps.onlyTools ? [...deps.onlyTools] : null,
      informationOnly: !!deps.informationOnly,
    };
    const key = hasSideEffect(spec) ? await operationKey(spec) : undefined;
    if (journal.shouldStop(run.id) || deps.shouldStopPhoneTask?.()) {
      run.state = "suspended";
      run.outcome = "cancelled";
      run.reason = "Stopped before execution.";
      const stopped: ToolResult = { ok: false, error: "cancelled", summary: "Stopped." };
      stopped.result = agentResult(stopped, run.objective, tool);
      return stopped;
    }
    const operation = key ? { id: `${run.id}:${key}:0`, key, tool } : undefined;
    if (operation) run.operations = [operation];
    run.plan.push(tool);
    run.pending = {
      id: operation?.id ?? run.id,
      tool,
      state: "intent_recorded",
      effect: !!operation,
    };
    journal.save(run);
    const output = await dispatch(spec, {
      ...deps,
      operationId: operation?.id,
      toolActivity: activity,
      shouldStopPhoneTask: () => journal.shouldStop(run.id) || !!deps.shouldStopPhoneTask?.(),
    });
    output.result = agentResult(output, run.objective, tool);
    output.ok = output.result.ok;
    output.summary = output.result.summary;
    run.results.push(output.result);
    nativeOutcomeId = output.nativeOutcomeId;
    nativeResultId = output.result.result_id;
    if (operation)
      Object.assign(operation, {
        resultId: output.result.result_id,
        ...(output.nativeOutcomeId ? { nativeOutcomeId: output.nativeOutcomeId } : {}),
      });
    run.pending = null;
    const stopped = journal.shouldStop(run.id) || !!deps.shouldStopPhoneTask?.();
    run.state = stopped || !output.ok ? "suspended" : "succeeded";
    run.outcome = stopped ? "cancelled" : output.result.status;
    if (stopped) run.reason = "Stopped. The already-started action's receipt is retained.";
    return output;
  } finally {
    count(run.metrics, "executing_ms", Date.now() - started);
    if (run.state === "running") run.state = "suspended";
    journal.save(run);
    if (nativeOutcomeId)
      platform.watchOutcome?.(nativeOutcomeId, () => {
        void recovery
          .check(run.id)
          .then(() => {
            const receipt = nativeResultId ? journal.readResult(run.id, nativeResultId) : undefined;
            if (receipt) reconcileToolActivity(deps.onToolActivity, activity, receipt, started);
          })
          .catch(() => {
            // Preserve uncertainty when the original receipt or durable storage is unavailable.
          });
      });
  }
}
