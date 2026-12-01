// THROWAWAY differential check: the original TypeScript vs the Rust-backed facades.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KV } from "../memory/store";
import * as oldQ from "./old_quota";
import * as newQ from "../quota";
import * as oldE from "./old_errorClass";
import * as newE from "../errorClass";
import * as oldC from "./old_modelCatalog";
import * as newC from "../modelCatalog";
import * as oldR from "./old_modelRemap";
import * as newR from "../modelRemap";

let seed = 12345;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

function memKV(): KV & { mem: Map<string, string> } {
  const mem = new Map<string, string>();
  return {
    mem,
    get: (k) => mem.get(k) ?? null,
    set: (k, v) => void mem.set(k, v),
    remove: (k) => void mem.delete(k),
  };
}

const TEXTS = [
  "",
  "groq 429",
  "Rate limit reached for model `openai/gpt-oss-20b` on tokens per minute (TPM): Limit 8000, Used 7600, Requested 1200. Please try again in 6.3s.",
  "Rate limit reached … on requests per day (RPD): Limit 1000, Used 1000",
  '{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]}]}}',
  '{"error":{"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}',
  "x:free is temporarily rate-limited upstream. Please retry shortly",
  "quota exceeded",
  "RESOURCE_EXHAUSTED",
  "Too Many Requests",
  "network timeout",
  "Failed to fetch",
  "TypeError: fetch failed",
  "Load failed",
  "connection reset",
  "Service Unavailable",
  "native http error",
  "CORS blocked",
  "Not Found",
  "The operation was aborted",
  "signal is aborted without reason",
  "AbortSignal timeout",
  "This model models/gemini-2.0-flash is no longer available. Please update your code to use models/gemini-3.6-flash.",
  "This model models/gemini-2.0-flash is no longer available.\nPlease update your code to use models/Gemma-4-31B)",
  "is no longer available. Please update your code to use models/evil-thing",
  "no longer available use   models/gemini-x...,)",
  "Request too large for model on tokens per minute (TPM): Limit 30000, Requested 33476",
  "tokens per day: Limit 500,000",
  "TOKENS PER MINUTE: LIMIT 9",
  "requests per minute (RPM): limit: 30",
  "Limit 30000, Requested 33476",
  "tokens per minute (TPM): no number",
  "Limit 0 tpm",
  "toKens per day limit 5",
  "toſens per day limit 5", // long s: not "tokens" to JS's /i
  "Keep tpm limit 7", // Kelvin sign
  "Please try again in 2m59.56s.",
  "Please retry in 7.6s.",
  "please RETRY IN 1h 2m 3s",
  "try again in 7.6S",
  "try again in 500ms",
  '"retryDelay": "42s"',
  '"retryDelay" : "1.5s" and try again in 9s',
  "ΣΑΣ İstanbul ǅ",
  "429",
];
const STATUSES = [0, 400, 401, 403, 404, 408, 409, 410, 413, 422, 429, 500, 503, 599, -0, NaN, Infinity, 7.5];

function errorPair(): [unknown, unknown] {
  const kind = rnd();
  if (kind < 0.6) {
    const status = pick(STATUSES);
    const message = pick(TEXTS);
    const detail = rnd() < 0.3 ? undefined : pick(TEXTS);
    const retryAfterMs = rnd() < 0.5 ? null : rnd() * 10000;
    return [
      new oldE.ProviderError(message, { status, detail, retryAfterMs }),
      new newE.ProviderError(message, { status, detail, retryAfterMs }),
    ];
  }
  const shared: unknown =
    kind < 0.75
      ? Object.assign(new Error(pick(TEXTS)), rnd() < 0.3 ? { name: "AbortError" } : {})
      : kind < 0.8
        ? new TypeError(pick(TEXTS))
        : kind < 0.85
          ? pick(TEXTS)
          : kind < 0.88
            ? null
            : kind < 0.9
              ? undefined
              : kind < 0.93
                ? { message: pick(TEXTS), name: pick(["AbortError", 5, undefined]) }
                : kind < 0.96
                  ? 429
                  : { status: 429 };
  return [shared, shared];
}

describe("errorClass parity", () => {
  it("classifies the same", () => {
    for (let i = 0; i < 4000; i++) {
      const [o, n] = errorPair();
      const ctx = { o, i };
      expect(newE.isRateLimitSignal(n), JSON.stringify(ctx)).toBe(oldE.isRateLimitSignal(o));
      expect(newE.limitWindow(n)).toBe(oldE.limitWindow(o));
      expect(newE.isFatalForRoute(n)).toBe(oldE.isFatalForRoute(o));
      expect(newE.isModelGone(n)).toBe(oldE.isModelGone(o));
      expect(newE.retiredModelReplacement(n)).toBe(oldE.retiredModelReplacement(o));
      expect(newE.isRetryable(n)).toBe(oldE.isRetryable(o));
      expect(newE.isAbort(n)).toBe(oldE.isAbort(o));
    }
  });

  it("reads Retry-After the same", () => {
    const headers = [null, undefined, "", "7", " 12 ", "0", "1e3", "0x10", "abc", "Infinity", "-5", "7.66s", "  "];
    for (const h of headers) {
      for (const body of [undefined, "", ...TEXTS, `try again in ${"9".repeat(400)}s`]) {
        const bag = h === undefined ? undefined : { get: () => h };
        const want = oldE.retryAfterMsFrom(bag as never, body);
        const got = newE.retryAfterMsFrom(bag as never, body);
        expect(got, `${h} | ${body}`).toBe(want);
      }
    }
  });
});

describe("quota parity", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const values = [
    null, undefined, "", "0", "1", "50", "9000", "7.66s", "2m59.56s", "1h30m", "5s", "30", " 3 ",
    "500ms", "abc", "1e3", "-1", "0x1f", "1d", `${"9".repeat(400)}s`,
  ];

  it("runs the same random op sequences to the same answers and the same stored bytes", () => {
    for (let run = 0; run < 60; run++) {
      const ko = memKV();
      const kn = memKV();
      oldQ.setStorage(ko);
      newQ.setStorage(kn);
      oldQ.reset();
      newQ.reset();
      let now = 1_727_000_000_000 + Math.floor(rnd() * 1e9);
      vi.setSystemTime(now);
      const routes = [0, 1, 2].flatMap((keyIndex) =>
        ["openai/gpt-oss-120b", "gemini-2.5-flash"].map((model) => ({
          provider: model.startsWith("gemini") ? "gemini" : "groq",
          model,
          keyIndex,
        })),
      );
      for (let step = 0; step < 300; step++) {
        const r = pick(routes);
        const op = Math.floor(rnd() * 20);
        const label = `run ${run} step ${step} op ${op}`;
        switch (op) {
          case 0:
          case 1: {
            const opts: Record<string, unknown> = {};
            if (rnd() < 0.5) opts.retryAfterMs = pick([null, 0, 100, 5000, 7660.000000000001, 600_000, 99 * 86400000, Infinity, 2.5e7]);
            if (rnd() < 0.4) opts.quotaSignal = rnd() < 0.5;
            if (rnd() < 0.2) opts.durationMs = pick([86400000, 1000, 0]);
            if (rnd() < 0.5) opts.window = pick(["minute", "day", null]);
            expect(newQ.bench(r, opts), label).toBe(oldQ.bench(r, opts));
            break;
          }
          case 2:
            newQ.onSuccess(r);
            oldQ.onSuccess(r);
            break;
          case 3:
          case 4:
            expect(newQ.usable(r), label).toBe(oldQ.usable(r));
            break;
          case 5:
            expect(newQ.readyIn(r), label).toBe(oldQ.readyIn(r));
            expect(newQ.cooldownRemaining(r), label).toBe(oldQ.cooldownRemaining(r));
            break;
          case 6:
            expect(newQ.soonestReset(), label).toBe(oldQ.soonestReset());
            expect(newQ.exhaustedMessage(), label).toBe(oldQ.exhaustedMessage());
            break;
          case 7: {
            const h: Record<string, unknown> = {};
            for (const name of [
              "x-ratelimit-remaining-requests",
              "x-ratelimit-remaining-tokens",
              "x-ratelimit-reset-requests",
              "x-ratelimit-reset-tokens",
              "retry-after",
            ]) {
              if (rnd() < 0.5) h[name] = pick(values);
            }
            const bag = { get: (k: string) => (h[k] ?? null) as string | null };
            const status = pick([200, 429, 500]);
            newQ.noteResponse(r, status, bag);
            oldQ.noteResponse(r, status, bag);
            break;
          }
          case 8: {
            const msg = pick(TEXTS);
            expect(newQ.learnLimit(r, msg), label).toEqual(oldQ.learnLimit(r, msg));
            expect(newQ.learnedLimits(r)).toEqual(oldQ.learnedLimits(r));
            break;
          }
          case 9:
            expect(JSON.stringify(newQ.snapshot()), label).toBe(JSON.stringify(oldQ.snapshot()));
            break;
          case 10: {
            const force = rnd() < 0.5;
            newQ.save(force);
            oldQ.save(force);
            expect(kn.mem.get("jarvis.quota.v1"), label).toBe(ko.mem.get("jarvis.quota.v1"));
            break;
          }
          case 11:
            if (rnd() < 0.3) {
              newQ.save(true);
              oldQ.save(true);
              expect(kn.mem.get("jarvis.quota.v1"), label).toBe(ko.mem.get("jarvis.quota.v1"));
              newQ.load();
              oldQ.load();
            }
            break;
          case 12:
            if (rnd() < 0.1) {
              newQ.clear();
              oldQ.clear();
            }
            break;
          default:
            now += pick([0, 1, 999, 7_000, 20_000, 60_000, 130_000, 3_600_000, 86_400_000]);
            vi.setSystemTime(now);
        }
      }
      newQ.save(true);
      oldQ.save(true);
      expect(kn.mem.get("jarvis.quota.v1")).toBe(ko.mem.get("jarvis.quota.v1"));
      expect(JSON.stringify(newQ.snapshot())).toBe(JSON.stringify(oldQ.snapshot()));
    }
  });

  it("restores the same from hand-made and malformed records", () => {
    vi.setSystemTime(1_000_000);
    const S = "\u001f";
    const records = [
      "",
      "not json",
      "null",
      "[1,2]",
      '{"cooldowns":5}',
      JSON.stringify({
        cooldowns: { [`a${S}b${S}0`]: 2_000_000, bad: 2_000_000, [`a${S}b${S}`]: 3e6, [`a${S}b${S}1.5`]: 3e6, [`x${S}y${S}2`]: "soon", [`p${S}q${S}0`]: 5 },
        hits: { [`a${S}b${S}0`]: [1, "x", 900_000, 999_999], [`a${S}b${S}1`]: 7, [`c${S}d${S}0`]: [] },
        learned: { [`a${S}b`]: { tpm: 30000, rpd: 5 }, "7": { tpm: 1 }, z: { "3": 1, tpd: 2 } },
        extra: true,
      }),
      `{"cooldowns":{"a${"\\u001f"}b${"\\u001f"}0":2000000,"a${"\\u001f"}b${"\\u001f"}0":2500000},"learned":{}}`,
    ];
    for (const raw of records) {
      const ko = memKV();
      const kn = memKV();
      ko.set("jarvis.quota.v1", raw);
      kn.set("jarvis.quota.v1", raw);
      oldQ.setStorage(ko);
      newQ.setStorage(kn);
      oldQ.load();
      newQ.load();
      expect(JSON.stringify(newQ.snapshot()), raw).toBe(JSON.stringify(oldQ.snapshot()));
      oldQ.save(true);
      newQ.save(true);
      expect(kn.mem.get("jarvis.quota.v1"), raw).toBe(ko.mem.get("jarvis.quota.v1"));
    }
  });

  it("formats and parses the same", () => {
    for (const ms of [null, -1, 0, 1, 89_999, 90_000, 150_000, 3_599_999, 3_600_000, 5_399_999, 5_400_000, 86_399_999, 86_400_000, NaN, Infinity, -Infinity, 1e21]) {
      expect(newQ.formatEta(ms), String(ms)).toBe(oldQ.formatEta(ms));
    }
    for (const v of values) expect(newQ.headerNumber(v as string), String(v)).toBe(oldQ.headerNumber(v as string));
    for (const t of [...TEXTS, null, undefined]) expect(newQ.parseLimit(t), String(t)).toEqual(oldQ.parseLimit(t));
    for (const k of [0, 1, -0, 1.5, 1e21, NaN, Infinity]) {
      const r = { provider: "p", model: "m/x:y", keyIndex: k };
      expect(newQ.routeKey(r)).toBe(oldQ.routeKey(r));
    }
  });
});

describe("modelCatalog parity", () => {
  const ids = [
    "", "openai/gpt-oss-120b", "nvidia/nemotron-3-super-120b-a12b:free", "GEMINI-3.8-Flash-Lite", "gemini-3.8-flash",
    "  meta/llama-3.3-70b-instruct  ", "whisper-large-v3-turbo", "gemini-flash-latest", "mistral-small-latest",
    "mistral-large-2", "mistral-large-2411", "mistral-large", "mistral-large-latest", "mistral-nemo-12b", "mistral-nemotron",
    "ministral-3-14b", "ministral-8b", "recurrentgemma-2b", "gemma-2-9b", "acme-mini-9", "acmegemini-9", "x/y/z-e4b",
    "qwen/qwen3.8-27b", "openai/gpt-oss-safeguard-20b", "gemini-omni-1", "llama2-70b", "llama-2-7b", "phi-4-mini",
    "codellama-34b", "some-new-model", "inkling-small-2", "deepseek-coder-6.7b", "a:free:free", "kKe-mini",
  ];
  it("answers the same", () => {
    for (const id of ids) {
      expect(newC.normalize(id), id).toBe(oldC.normalize(id));
      expect(newC.excluded(id), id).toBe(oldC.excluded(id));
      expect(newC.lookup(id), id).toEqual(oldC.lookup(id));
      expect(newC.guessScore(id), id).toBe(oldC.guessScore(id));
      for (const s of [0, 6, 34.9, 35, 99, NaN, Infinity, -Infinity]) {
        expect(newC.tierFor(id, s), `${id} ${s}`).toBe(oldC.tierFor(id, s));
      }
    }
    for (const limit of [undefined, 0, 1, 2, 3, 7, 40, 41, 100, -5, 2.5, NaN, Infinity, -Infinity, -0]) {
      expect(newC.anchors(limit), String(limit)).toBe(oldC.anchors(limit));
    }
  });
});

describe("modelRemap parity", () => {
  it("records and follows the same", () => {
    const alphabet = ["a", "b", "c", " d ", "", "e", ...Array.from({ length: 30 }, (_, i) => `m-${i}`)];
    newR.clearRemaps();
    oldR.clearRemaps();
    for (let i = 0; i < 3000; i++) {
      if (rnd() < 0.5) {
        const from = pick(alphabet);
        const to = pick(alphabet);
        newR.recordRemap(from, to);
        oldR.recordRemap(from, to);
        expect(newR.remapEntries(), `${from}->${to}`).toEqual(oldR.remapEntries());
      } else {
        const id = pick(alphabet);
        expect(newR.liveModelId(id), id).toBe(oldR.liveModelId(id));
      }
      if (rnd() < 0.01) {
        newR.clearRemaps();
        oldR.clearRemaps();
      }
    }
  });
});
