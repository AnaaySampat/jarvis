/**
 * The nightly digest (digest.ts) while the phone charges overnight, with JARVIS closed.
 *
 * A hidden WebView is paused about a minute after JARVIS leaves the foreground, so the
 * app can't make the call at night itself. Instead, each time JARVIS steps back it
 * prepares tonight's call (the same prompt the in-app digest sends) and arms
 * OvernightDigest.kt with it: a WorkManager job that runs once in the 02:00–06:00
 * window, only while charging and online, and keeps the model's reply. The next time
 * JARVIS opens, the reply is applied here — no second call.
 *
 * No key travels with the job (MASTERPLAN F1): the phone calls the routes in its model
 * plan (operator/modelPlan.ts → ModelPlan.kt) with keys from the Keystore. The prompt
 * (the user's own words) is kept encrypted on the phone, so the job survives Android
 * restarting the app, and is deleted once the night is over. A night the phone wasn't
 * charging is done in-app as before. Which night to arm is core/src/memory/digest.rs
 * (`overnight_plan`).
 */

import { coreCall } from "../core";
import { benchFromNative } from "../ask";
import { digestArm, digestTake } from "../platform";
import {
  applyDigest,
  digestEnabled,
  lastDigest,
  localDate,
  prepareDigest,
  type DigestResult,
} from "./digest";
import { makeKV, readJson, writeJson, type MemoryStore } from "./store";

const PENDING_KEY = "jarvis.android.digest.pending.v1";
const kv = makeKV();

/** What was armed: enough to apply the reply (the hashes it read) and to tell whether
 *  native still holds it (the token). No prompt and no keys. */
interface Pending {
  token: string;
  night: string;
  read: number;
  hashes: string[];
}

interface NightPlan {
  night: string;
  startHour: number;
  endHour: number;
}

function pending(): Pending | null {
  const p = readJson<Pending | null>(kv, PENDING_KEY, null);
  return p && typeof p.token === "string" && Array.isArray(p.hashes) ? p : null;
}

function clearPending(): void {
  writeJson(kv, PENDING_KEY, null);
}

/** The night an overnight job is armed for, if any — the in-app digest leaves that
 *  night to it while its window is open (`digestDue(now, overnightNight())`). */
export function overnightNight(): string | null {
  return pending()?.night ?? null;
}

/** Epoch ms of `hour`:00 local time on `date` (`YYYY-MM-DD`). */
function at(date: string, hour: number): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, hour).getTime();
}

function token(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** What collectOvernight found: what the digest added (null = nothing to apply),
 *  whether native still holds the armed job (false once it ran or was lost: arm again), and
 *  whether there is a native side at all (false in a browser). */
export interface Collected {
  result: DigestResult | null;
  armed: boolean;
  native: boolean;
}

/** Apply a finished night, if native has one for what was armed. */
export async function collectOvernight(memory: MemoryStore, saJson?: string): Promise<Collected> {
  const mine = pending();
  const got = await digestTake();
  if (!got) return { result: null, armed: false, native: false };
  const out = got.outcome;
  // Quota the job ran into is the same quota chat and phone tasks share.
  for (const b of out?.benches ?? []) benchFromNative(b);
  if (!mine || !out || out.token !== mine.token) {
    return { result: null, armed: !!mine && got.armed === mine.token, native: true };
  }
  clearPending();
  if (out.state !== "done" || !out.reply || lastDigest() === mine.night) {
    return { result: null, armed: false, native: true };
  }
  const result = await applyDigest(memory, out.reply, mine, mine.night, saJson);
  return { result, armed: false, native: true };
}

/**
 * Arm tonight's job (or cancel it: digest off, nothing new to read, no route). Call it
 * when JARVIS steps back — the WebView has about a minute left — after
 * collectOvernight. Skips the call when what's armed is already what it would arm.
 */
export async function armOvernight(
  memory: MemoryStore,
  /** Routes the phone can call with its own keys (the last model-plan sync's `usable`). */
  planRoutes: number,
  stillArmed: boolean,
  now: Date = new Date(),
): Promise<"armed" | "same" | "cancelled" | "failed"> {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const plan = coreCall<NightPlan | null>(
    "memory.overnight_plan",
    digestEnabled(),
    now.getHours(),
    lastDigest(),
    localDate(now),
    localDate(tomorrow),
  );
  const prepared = plan ? await prepareDigest(memory) : null;
  const mine = pending();
  const cancel = async () => {
    if (mine)
      await digestArm({
        token: "",
        night: "",
        start: 0,
        end: 0,
        system: "",
        user: "",
      });
    clearPending();
    return "cancelled" as const;
  };
  // No route the phone can call with its own keys (none set, or all changed since):
  // nothing could run tonight, so the app does the night instead.
  if (!plan || !prepared?.read || !(planRoutes > 0)) return cancel();
  if (stillArmed && mine?.night === plan.night && mine.hashes.join() === prepared.hashes.join()) {
    return "same";
  }
  const t = token();
  const res = await digestArm({
    token: t,
    night: plan.night,
    start: at(plan.night, plan.startHour),
    end: at(plan.night, plan.endHour),
    system: prepared.system,
    user: prepared.user,
  });
  if (!res?.ok) {
    clearPending();
    return "failed";
  }
  writeJson(kv, PENDING_KEY, {
    token: t,
    night: plan.night,
    read: prepared.read,
    hashes: prepared.hashes,
  } satisfies Pending);
  return "armed";
}
