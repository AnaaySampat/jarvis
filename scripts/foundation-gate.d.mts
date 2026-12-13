// Types for foundation-gate.mjs, for the app's TypeScript tests (selfTest.test.ts).
export const WORKFLOWS: string[];
export const REQUIRED_CHECKS: string[];
export function evaluateFoundationGate(evidence: unknown): {
  passed: boolean;
  live_runs: number;
  completion_rate: number;
  expanded_beta_ready: boolean;
  reasons: string[];
};
