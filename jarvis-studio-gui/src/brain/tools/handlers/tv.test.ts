/**
 * `tv_control` through the real dispatcher with an ADB TV, a Cast device, or both: which TV
 * an action goes to, and that a cast is asked about first (deviceApproval.ts) and nothing is
 * sent on a no.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { dispatch, type DispatchDeps } from "../dispatch";
import { toSpec } from "../registry";
import type { BrainConfig } from "../../config";
import type { Platform } from "../../platform";
import type { ShellReply, TvShell } from "../../remote/tv";
import { forgetThis, noteShared, type CastTv } from "../../remote/cast";

const CAST: CastTv = {
  id: "abc123",
  name: "Bedroom TV",
  model: "Chromecast",
  host: "192.168.1.40",
  port: 8009,
};

/** A fake ADB TV; `off` answers nothing, so a cast ends at once as unreachable. */
function adbTv(off = false): TvShell & { sent: string[] } {
  const sent: string[] = [];
  const shell = (async (command: string): Promise<ShellReply> => {
    sent.push(command);
    return off
      ? { ok: false, output: "", exitCode: -1, summary: "The TV didn't answer." }
      : { ok: true, output: "", exitCode: 0, summary: "" };
  }) as TvShell & { sent: string[] };
  shell.sent = sent;
  shell.label = "Living room TV";
  return shell;
}

function setUp(opts: { tv?: TvShell | null; castTv?: CastTv | null; answer?: string }) {
  const authorize = vi.fn(async () => opts.answer ?? "allow");
  const deps = {
    platform: {} as Platform,
    config: { tier: "groq", model: "m", keys: { groq: ["k"] } } as BrainConfig,
    tv: opts.tv ?? null,
    castTv: opts.castTv ?? null,
    authorizePhoneAction: authorize,
  } as unknown as DispatchDeps;
  const run = (args: Record<string, unknown>) => dispatch(toSpec("tv_control", args), deps);
  return { run, authorize };
}

const castCalls = () =>
  invokeMock.mock.calls.map((c) => String(c[0])).filter((c) => c.startsWith("plugin:phone|cast_"));

describe("tv_control picks the TV and asks before a cast", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({ ok: true, verified: "playing", summary: "", title: "" });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    forgetThis();
  });

  it("says when no TV is set up", async () => {
    const { run } = setUp({});
    expect((await run({ action: "pause" })).summary).toMatch(/No TV is set up/);
  });

  it("casts a link to the Cast device after the yes, and sends nothing on a no", async () => {
    const yes = setUp({ castTv: CAST });
    const r = await yes.run({ action: "cast", target: "https://x.io/clip.mp4" });
    expect(r).toMatchObject({ ok: true, summary: "Playing that link on Bedroom TV." });
    expect(yes.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ action: "device:cast", target: "Bedroom TV", risk: "R2" }),
    );
    expect(castCalls()).toEqual(["plugin:phone|cast_play"]);

    invokeMock.mockClear();
    const no = setUp({ castTv: CAST, answer: "deny" });
    expect((await no.run({ action: "cast", target: "https://x.io/clip.mp4" })).ok).toBe(false);
    expect(castCalls()).toEqual([]);
  });

  it("casts 'this' — the link just shared", async () => {
    noteShared("https://youtu.be/dQw4w9WgXcQ");
    const { run } = setUp({ castTv: CAST });
    await run({ action: "cast", what: "this" });
    expect(invokeMock).toHaveBeenCalledWith(
      "plugin:phone|cast_play",
      expect.objectContaining({ receiver: "youtube", videoId: "dQw4w9WgXcQ" }),
    );
  });

  it("keeps the ADB TV first, and asks before its cast too", async () => {
    const tv = adbTv();
    const no = setUp({ tv, castTv: CAST, answer: "deny" });
    const r = await no.run({ action: "cast", target: "https://youtu.be/dQw4w9WgXcQ" });
    expect(r.ok).toBe(false);
    expect(no.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ action: "device:cast", target: "Living room TV" }),
    );
    expect(tv.sent).toEqual([]);
    expect(castCalls()).toEqual([]);

    const off = adbTv(true);
    const yes = setUp({ tv: off, castTv: CAST });
    const r2 = await yes.run({ action: "cast", target: "https://youtu.be/dQw4w9WgXcQ" });
    expect(r2).toMatchObject({ ok: false, error: "tv_unreachable" });
    expect(off.sent.length).toBeGreaterThan(0);
    expect(castCalls()).toEqual([]);
  });

  it("goes to the Cast device when the user names it, or when only it can play the link", async () => {
    const tv = adbTv();
    const named = setUp({ tv, castTv: CAST });
    await named.run({ action: "pause", device: "the bedroom TV" });
    expect(castCalls()).toEqual(["plugin:phone|cast_media"]);
    expect(tv.sent).toEqual([]);

    invokeMock.mockClear();
    const mp4 = setUp({ tv, castTv: CAST });
    await mp4.run({ action: "cast", target: "https://x.io/clip.mp4" });
    expect(castCalls()).toEqual(["plugin:phone|cast_play"]);
    expect(tv.sent).toEqual([]);
  });

  it("asks nothing when there's no 'this' and nothing playing on the phone", async () => {
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "plugin:phone|media_now" ? { ok: false, summary: "Nothing is playing." } : {},
    );
    const tv = adbTv();
    const { run, authorize } = setUp({ tv });
    const r = await run({ action: "cast", what: "this" });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/couldn't tell what to put on the TV/);
    expect(authorize).not.toHaveBeenCalled();
    expect(tv.sent).toEqual([]);
  });

  it("leaves other ADB actions as they were: no approval", async () => {
    const tv = adbTv();
    const { run, authorize } = setUp({ tv, castTv: CAST });
    await run({ action: "stop" });
    expect(authorize).not.toHaveBeenCalled();
    expect(tv.sent.join("\n")).toMatch(/keyevent 86/);
  });
});

describe("tv_control's new fields", () => {
  it("lowers what and device only when given", () => {
    expect(
      toSpec("tv_control", { action: "cast", what: "this", device: "Bedroom TV" }),
    ).toMatchObject({ type: "tv_control", do: "cast", what: "this", device: "Bedroom TV" });
    const plain = toSpec("tv_control", { action: "stop" });
    expect(plain).not.toHaveProperty("what");
    expect(plain).not.toHaveProperty("device");
  });
});

describe("devices and device_plan with either TV", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({ ok: true, verified: "playing", summary: "", title: "" });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    forgetThis();
  });

  const plan = (what: string) =>
    toSpec("device_plan", { steps: JSON.stringify([{ kind: "tv.cast", what }]) });
  const depsOf = (tv: TvShell | null, castTv: CastTv | null) => {
    const authorize = vi.fn(async () => "allow");
    const deps = {
      platform: {} as Platform,
      config: { tier: "groq", model: "m", keys: { groq: ["k"] } } as BrainConfig,
      tv,
      castTv,
      authorizePhoneAction: authorize,
    } as unknown as DispatchDeps;
    return { deps, authorize };
  };

  it("runs a tv.cast step on a TV set up only for Google Cast, asked once", async () => {
    const { deps, authorize } = depsOf(null, CAST);
    const r = await dispatch(plan("https://x.io/clip.mp4"), deps);
    expect(r.ok).toBe(true);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(castCalls()).toEqual(["plugin:phone|cast_play"]);
  });

  it("asks once for a tv.cast step on the ADB TV too", async () => {
    const off = adbTv(true);
    const { deps, authorize } = depsOf(off, null);
    const r = await dispatch(plan("https://youtu.be/dQw4w9WgXcQ"), deps);
    expect(r.ok).toBe(false);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(off.sent.length).toBeGreaterThan(0);
  });

  it("devices status reads a Cast-only TV from the device, asking nothing", async () => {
    invokeMock.mockResolvedValue({
      ok: true,
      app: "YouTube",
      title: "Clip",
      playerState: "PLAYING",
      summary: "",
    });
    const { deps, authorize } = depsOf(null, CAST);
    const r = await dispatch(toSpec("devices", { action: "status" }), deps);
    expect(r.summary).toMatch(/Your TV: Bedroom TV is showing YouTube/);
    expect(r.summary).not.toMatch(/not set up/);
    expect(castCalls()).toEqual(["plugin:phone|cast_status"]);
    expect(authorize).not.toHaveBeenCalled();

    invokeMock.mockReset();
    invokeMock.mockRejectedValue(new Error("timed out"));
    const down = await dispatch(toSpec("devices", { action: "status" }), deps);
    expect(down.summary).toMatch(/Your TV: not reachable now/);
  });
});
