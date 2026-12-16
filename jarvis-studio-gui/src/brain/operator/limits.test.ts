import { expect, it } from "vitest";
import kt from "../../../src-tauri/tauri-plugin-phone/android/src/main/java/OperatorCore.kt?raw";
import {
  APPROVAL_PROMPT_TIMEOUT_MS,
  OPERATOR_HARD_DEADLINE_MS,
  OPERATOR_JOURNAL_DEADLINE_MS,
  OPERATOR_MODEL_TIMEOUT_MS,
  OPERATOR_VERIFICATION_HEADROOM_MS,
  OPERATOR_VERIFY_ATTEMPTS,
} from "./limits";

function kotlinConst(source: string, name: string): number {
  const m = source.match(new RegExp(`const val ${name} = ([\\d_]+)L?\\b`));
  if (!m) throw new Error(`${name} not found in OperatorCore.kt`);
  return Number(m[1]!.replace(/_/g, ""));
}

it("mirrors the native operator's limits exactly", () => {
  expect(kotlinConst(kt, "HARD_DEADLINE_MS")).toBe(OPERATOR_HARD_DEADLINE_MS);
  expect(kotlinConst(kt, "MODEL_TIMEOUT_MS")).toBe(OPERATOR_MODEL_TIMEOUT_MS);
  expect(kotlinConst(kt, "VERIFY_ATTEMPTS")).toBe(OPERATOR_VERIFY_ATTEMPTS);
});

it("gives the journal room for consent, the whole operator budget and its completion check", () => {
  // A finished task must never be rejected at commit (verification_commit_failed).
  expect(OPERATOR_JOURNAL_DEADLINE_MS).toBeGreaterThanOrEqual(
    APPROVAL_PROMPT_TIMEOUT_MS + OPERATOR_HARD_DEADLINE_MS + OPERATOR_VERIFICATION_HEADROOM_MS,
  );
  // Headroom: the step in flight at the deadline, then two looks of VERIFY_ATTEMPTS calls.
  expect(OPERATOR_VERIFICATION_HEADROOM_MS).toBeGreaterThanOrEqual(
    OPERATOR_MODEL_TIMEOUT_MS * (1 + 2 * OPERATOR_VERIFY_ATTEMPTS),
  );
  // The old value that broke: 450s < 90s consent + 420s operator.
  expect(OPERATOR_JOURNAL_DEADLINE_MS).toBeGreaterThan(450_000);
});
