/**
 * The self-test (MASTERPLAN F0, first step): Settings ▸ Diagnostics ▸ Run self-test runs
 * ten checks that need no human and change nothing on the phone, then offers the results
 * as a JSON file shaped like `docs/acceptance/foundation-evidence.json`.
 *
 * This module runs the probes and times them (effects); the verdicts and the file are the
 * core's (`core/src/setup/self_test.rs`). Every probe is read-only: the one that goes
 * through the dispatcher asks for the time (`get_time`), so the chokepoint is exercised
 * without touching anything. A probe that couldn't run is "skipped" or "failed", never
 * "passed": the self-test's word is only as good as what it actually saw.
 */

import { coreCall } from "./core";
import { readEcosystemHealth, type NativeHealth } from "./platform";
import type { ActionSpec, ToolResult } from "./types";

export type Verdict = "passed" | "failed" | "skipped";

export interface SelfTestCheck {
  id: string;
  title: string;
  status: Verdict;
  detail: string;
  ms: number;
}

export interface SelfTestFile {
  build_id: string;
  runs: [];
  checks: Record<string, never>;
  stops: [];
  devices: [];
  battery: [];
  self_test: {
    kind: "self_test";
    at: string;
    passed: number;
    failed: number;
    skipped: number;
    note: string;
    results: SelfTestCheck[];
  };
}

export interface SelfTestInputs {
  /** useBrain's sysInfo: whether keys are saved and the wake word is on. */
  sysInfo: Record<string, unknown>;
  /** usePcLink's state when a PC is paired; "" when none is. */
  pcState: string;
  /** The brain's one standalone entry to the dispatcher; absent before it's built. */
  executeAction?: (spec: ActionSpec) => Promise<ToolResult>;
  /** Overridable for tests. */
  readHealth?: () => Promise<NativeHealth | null>;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now?: () => number;
}

const PROBE_KEY = "jarvis_self_test_probe";

async function timed<T>(
  ms: Record<string, number>,
  id: string,
  probe: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  try {
    return await probe();
  } finally {
    ms[id] = Date.now() - started;
  }
}

/** Run the checks and build the file. Never throws: a probe that throws failed. */
export async function runSelfTest(inputs: SelfTestInputs): Promise<SelfTestFile> {
  const now = inputs.now ?? Date.now;
  const ms: Record<string, number> = {};
  const storage =
    inputs.storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);

  const core = await timed(ms, "core", async () => {
    try {
      return (
        coreCall("policy.task_model_class", "hi") === "dumb" &&
        coreCall("policy.model_class_for", "gemini-2.5-pro") === "very-smart"
      );
    } catch {
      return false;
    }
  });

  const stored = await timed(ms, "storage", async () => {
    if (!storage) return false;
    try {
      const value = `probe-${now()}`;
      storage.setItem(PROBE_KEY, value);
      const back = storage.getItem(PROBE_KEY);
      storage.removeItem(PROBE_KEY);
      return back === value && storage.getItem(PROBE_KEY) === null;
    } catch {
      return false;
    }
  });

  const health = await timed(ms, "bridge", async () => {
    try {
      return (await (inputs.readHealth ?? readEcosystemHealth)()) ?? null;
    } catch {
      return null;
    }
  });
  const native = health?.ok === true ? health : null;
  const perm = (name: string): boolean | null => {
    const v = native?.permissions?.[name];
    return typeof v === "boolean" ? v : null;
  };

  let dispatchOk: boolean | null = null;
  let dispatchSummary = "";
  if (inputs.executeAction) {
    const out = await timed(ms, "dispatch", async () => {
      try {
        return await inputs.executeAction!({ type: "time" });
      } catch (err) {
        return { ok: false, summary: String((err as Error)?.message ?? err) } as ToolResult;
      }
    });
    // Only the result's own word counts (CLAUDE.md rule 3).
    dispatchOk = out?.ok === true;
    dispatchSummary = String(out?.summary ?? "").slice(0, 160);
  }

  const { sysInfo } = inputs;
  const probes = {
    core,
    storage: stored,
    bridge: native !== null,
    accessibility: perm("accessibility"),
    microphone: perm("microphone"),
    battery_exempt: native ? native.batteryExempt : null,
    background_restricted: native ? native.backgroundRestricted : null,
    wake_word_on: sysInfo.wake_word !== false,
    wake_listening: native ? native.wakeListening : null,
    keys: sysInfo.needs_setup === false,
    dispatch_ok: dispatchOk,
    dispatch_summary: dispatchSummary,
    pc_state: inputs.pcState,
    ms,
  };
  const build = native
    ? `JARVIS ${native.appVersion} (Android API ${native.sdk})`
    : "browser preview";
  return coreCall("setup.self_test", probes, build, new Date(now()).toISOString());
}
