/**
 * A stand-in for the core's `proof` domain (`core/src/proof.rs`), for the tests written
 * before it landed. It steps aside for the real one as soon as the core has it; then this
 * file and the `vi.mock("./core", …)` lines that use it can go.
 */
import type { Failure, Lesson, Outcome } from "./proof";

type Core = typeof import("./core");

const ops: Record<string, (...args: never[]) => unknown> = {
  note: (ledger: Outcome[], add: Outcome[]) => [...ledger, ...add],
  scorecard: (ledger: Outcome[]) => {
    const tried = ledger.filter((o) => o.status !== "blocked");
    const keys = [...new Set(tried.map((o) => `${o.app}|${o.action}`))];
    const rows = keys.map((key) => {
      const own = tried.filter((o) => `${o.app}|${o.action}` === key);
      const n = (status: string) => own.filter((o) => o.status === status).length;
      const [app, action] = key.split("|");
      return {
        app,
        action,
        tried: own.length,
        verified: n("verified"),
        unconfirmed: n("unconfirmed"),
        failed: n("failed"),
        median_ms: null,
        last_at: own.at(-1)!.at,
        line: `Worked ${n("verified")} of ${own.length} times.`,
      };
    });
    return {
      rows,
      tried: tried.length,
      verified: tried.filter((o) => o.status === "verified").length,
    };
  },
  usual_time: (ledger: Outcome[], app: string, action: string) => {
    const ms = ledger
      .filter((o) => o.status === "verified" && o.app === app && o.action === action)
      .map((o) => o.ms)
      .sort((a, b) => a - b);
    return ms.length < 3 ? null : { ms: ms[Math.floor(ms.length / 2)], n: ms.length };
  },
  order_routes: (
    routes: Array<{ id: string; ranked: boolean }>,
    ledger: Outcome[],
    action: string,
    avoid: string[],
  ) => {
    const end = routes.findIndex((r) => !r.ranked);
    const front = end < 0 ? routes.length : end;
    const poor = (id: string) => {
      const own = ledger.filter((o) => o.route === id && o.action === action);
      const failed = own.filter((o) => o.status === "failed" && o.cause === "model").length;
      return own.length >= 5 && failed > 0 && (failed * 2 >= own.length || avoid.includes(id));
    };
    const at = routes.map((_, i) => i);
    const lead = at.slice(0, front);
    return [
      ...lead.filter((i) => !poor(routes[i]!.id)),
      ...lead.filter((i) => poor(routes[i]!.id)),
      ...at.slice(front),
    ];
  },
  lessons_apply: (lessons: Lesson[], at: { app: string; action: string }) => {
    const on = lessons.filter(
      (l) => l.state === "on" && l.app === at.app && l.action === at.action,
    );
    return {
      notes: on.filter((l) => l.kind === "app_note").map((l) => l.line),
      avoid: on.filter((l) => l.kind === "avoid_route").map((l) => l.route),
    };
  },
  lessons_prompt: (failures: Failure[]) =>
    failures.length < 2 ? null : { system: "", user: JSON.stringify(failures) },
};

/** `vi.mock("./core", withFakeProof)`: `proof.*` is answered here, the rest by the core. */
export async function withFakeProof(importOriginal: () => Promise<unknown>): Promise<Core> {
  const core = (await importOriginal()) as Core;
  let landed: boolean | undefined;
  const real = () => {
    try {
      core.coreCall("proof.scorecard", [], 0);
      return true;
    } catch {
      return false;
    }
  };
  return {
    ...core,
    coreCall: <T>(op: string, ...args: unknown[]): T => {
      const fake = op.startsWith("proof.") ? ops[op.slice("proof.".length)] : undefined;
      // Through JSON both ways, as the real call goes.
      if (!fake || (landed ??= real())) return core.coreCall<T>(op, ...args);
      const plain = JSON.parse(JSON.stringify(args)) as never[];
      return JSON.parse(JSON.stringify(fake(...plain) ?? null)) as T;
    },
  };
}
