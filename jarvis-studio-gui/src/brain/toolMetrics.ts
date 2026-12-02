/** Counters describe observed execution, never estimated provider cost or accuracy.
 * `count` and `newMetrics` stay here (a clock read and a hot in-place mutator);
 * `toolPerformance` is Rust: `core/src/tools/perf.rs`. */
import { coreCall } from "./core";
/** Counters describe observed execution, never estimated provider cost or accuracy. */
export interface ToolMetrics {
  instrumentation_version?: 2;
  started_at_ms: number;
  ended_at_ms?: number;
  elapsed_ms: number;
  model_decisions: number;
  tool_calls: number;
  unverified_results: number;
  provider_cost: null;
  choosing_ms?: number;
  executing_ms?: number;
  verifying_ms?: number;
  model_requests?: number;
  fallbacks?: number;
  hedges?: number;
  proposed_calls?: number;
  invalid_calls?: number;
  scope_rejections?: number;
  duplicates_prevented?: number;
  parallel_reads?: number;
  budget_extensions?: number;
  direct_turns?: number;
  recovery_checks?: number;
  resumes?: number;
  /** Silent recheck rounds (a claim, a repeated earlier result, an unread phone fact). */
  rechecks?: number;
  /** Forced calls that came back empty and were asked again unforced. */
  empty_retries?: number;
  /** Each model request of the turn's choosing as it settled (AskOpts.onAttempt), capped. */
  attempts?: string[];
}
export type Counter = Exclude<
  keyof ToolMetrics,
  | "instrumentation_version"
  | "started_at_ms"
  | "ended_at_ms"
  | "elapsed_ms"
  | "tool_calls"
  | "unverified_results"
  | "provider_cost"
  | "attempts"
>;
export function count(metrics: ToolMetrics | undefined, key: Counter, amount = 1): void {
  if (metrics?.instrumentation_version === 2) metrics[key] = (metrics[key] ?? 0) + amount;
}
export function newMetrics(): ToolMetrics {
  return {
    instrumentation_version: 2,
    started_at_ms: Date.now(),
    elapsed_ms: 0,
    model_decisions: 0,
    tool_calls: 0,
    unverified_results: 0,
    provider_cost: null,
    choosing_ms: 0,
    executing_ms: 0,
    verifying_ms: 0,
    model_requests: 0,
    fallbacks: 0,
    hedges: 0,
    proposed_calls: 0,
    invalid_calls: 0,
    scope_rejections: 0,
    duplicates_prevented: 0,
    parallel_reads: 0,
    budget_extensions: 0,
    direct_turns: 0,
    recovery_checks: 0,
    resumes: 0,
    rechecks: 0,
    empty_retries: 0,
  };
}

export const DIAGNOSTIC_METRICS = [
  "instrumentation_version",
  "choosing_ms",
  "executing_ms",
  "verifying_ms",
  "model_requests",
  "fallbacks",
  "hedges",
  "proposed_calls",
  "invalid_calls",
  "scope_rejections",
  "duplicates_prevented",
  "parallel_reads",
  "budget_extensions",
  "direct_turns",
  "recovery_checks",
  "resumes",
  "rechecks",
  "empty_retries",
] as const;

/** Totals over finished, measured workflow tasks (`core/src/tools/perf.rs`). */
export function toolPerformance(
  tasks: Array<{ source?: string; hasWork?: boolean; status?: string; metrics?: ToolMetrics }>,
) {
  return coreCall<{
    tasks: number;
    verified: number;
    choosing_ms: number;
    executing_ms: number;
    verifying_ms: number;
    proposed: number;
    invalid: number;
    duplicates: number;
    requests: number;
    fallbacks: number;
    hedges: number;
  }>(
    "tools.tool_performance",
    // Only what the summary reads: tasks carry far more (logs, attempts...).
    tasks.map((task) => {
      const m = task.metrics;
      return {
        source: task.source,
        hasWork: task.hasWork,
        status: task.status,
        metrics: m && {
          instrumentation_version: m.instrumentation_version,
          choosing_ms: m.choosing_ms,
          executing_ms: m.executing_ms,
          verifying_ms: m.verifying_ms,
          proposed_calls: m.proposed_calls,
          invalid_calls: m.invalid_calls,
          duplicates_prevented: m.duplicates_prevented,
          model_requests: m.model_requests,
          fallbacks: m.fallbacks,
          hedges: m.hedges,
        },
      };
    }),
  );
}
