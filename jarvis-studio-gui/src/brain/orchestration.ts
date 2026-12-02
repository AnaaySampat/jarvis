/* Which tool calls may overlap and when a turn earns more rounds. The decisions are
 * Rust: `core/src/tools/orchestration.rs`. */
import { coreCall } from "./core";

export const parallelRead = (name: string): boolean => coreCall("tools.parallel_read", name);
export const TOOL_CALL_LIMIT = 24;
export const ADAPTIVE_ROUND_LIMIT = 6;

/** Extend only after a new, successful step; explicit scoped budgets stay exact. */
export function progressing(signatures: string[], successful: string[]): boolean {
  return coreCall("tools.progressing", signatures, successful);
}
