/**
 * Before a turn's first round: claim or begin its workflow, and scope the deps the
 * rounds run with (the continuation's tools, STOP, saved results, outcome checks).
 */

import type { ChatMessage, ToolDeclaration, ToolResult } from "../types";
import type { DispatchDeps } from "../tools/dispatch";
import { WorkflowJournal, type Workflow } from "../workflow";
import { continuationTools } from "../recovery";
import { conversationObjective } from "../conversation";
import { outcomeReconciler } from "./reconcile";
import type { ActivityEntry } from "./state";

/** The deps a turn's rounds run with: the caller's, scoped to this workflow. */
export type ScopedDeps = DispatchDeps & {
  informationOnly: boolean;
  shouldStopPhoneTask: () => boolean;
  readAgentResult: NonNullable<DispatchDeps["readAgentResult"]>;
  reconcileActionOutcome: (id: string) => Promise<ToolResult>;
};

/** The turn's workflow: a checked continuation's, or a new one for this objective. */
export function beginWorkflow(
  messages: ChatMessage[],
  deps: DispatchDeps,
): { journal: WorkflowJournal; objective: string; run: Workflow } {
  const journal = deps.journal ?? new WorkflowJournal();
  const objective = deps.resumeRun?.objective ?? conversationObjective(messages);
  const scope = {
    onlyTools: deps.onlyTools ? [...deps.onlyTools] : null,
    informationOnly: !!deps.informationOnly,
  };
  // A new run is saved once, with its scope (it used to be saved twice back to back).
  if (!deps.resumeRun) return { journal, objective, run: journal.begin(objective, scope) };
  const run = deps.resumeRun;
  if (!run.scope || run.state !== "running" || !journal.isLive(run.id))
    throw new Error("Continuation must claim a checked workflow first.");
  // The caller has already included the previous verdict in continuation context.
  run.completion = undefined;
  journal.save(run);
  return { journal, objective, run };
}

export function scopeDeps(
  deps: DispatchDeps,
  tools: ToolDeclaration[],
  fullTools: ToolDeclaration[] | undefined,
  journal: WorkflowJournal,
  run: Workflow,
  objective: string,
  executionResults: ToolResult[],
  resultActivities: Map<string, ActivityEntry>,
): ScopedDeps {
  return {
    ...deps,
    ...(deps.resumeRun
      ? {
          onlyTools: new Set(
            continuationTools(
              run,
              [...(fullTools ?? tools)].map((tool) => tool.name),
            ).filter((name) => !deps.onlyTools || deps.onlyTools.has(name)),
          ),
        }
      : {}),
    informationOnly: !!deps.informationOnly || !!run.scope!.informationOnly,
    shouldStopPhoneTask: () => journal.shouldStop(run.id) || Boolean(deps.shouldStopPhoneTask?.()),
    readAgentResult: (id: string) => journal.readResult(run.id, id),
    reconcileActionOutcome: outcomeReconciler({
      journal,
      run,
      deps,
      objective,
      executionResults,
      resultActivities,
    }),
  };
}
