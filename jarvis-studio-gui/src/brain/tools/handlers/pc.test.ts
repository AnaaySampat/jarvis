/**
 * `pc_tool` through the real dispatcher: the model's call lowers to one spec, dispatch()
 * routes it to the PC tools client, and a fake PC answers with the pc-tools-v1 golden
 * fixtures. A failure must come back as one, never as an empty success.
 */

import { describe, expect, it, vi } from "vitest";
import { dispatch, type DispatchDeps } from "../dispatch";
import { toSpec } from "../registry";
import { toolActivity } from "../../toolActivity";
import type { BrainConfig } from "../../config";
import type { Platform } from "../../platform";
import type { ActionSpec, ToolResult } from "../../types";
import { PcToolsClient } from "../../remote/pcTools";
import { ISSUED, LISTINGS, RESULTS, fakePc, memoryKV, type Reply } from "../../remote/pcTools.fake";

async function setUp(opts: { listing?: Reply; result?: Reply; on?: boolean } = {}) {
  const pc = fakePc(opts);
  const tools = pc.attach(
    new PcToolsClient(pc.link, memoryKV(), {
      now: () => ISSUED + 1_000,
      callTimeoutMs: 20,
      callGraceMs: 0,
    }),
  );
  if (opts.on !== false) await tools.setOn(true);
  const seen: Array<[ActionSpec, ToolResult]> = [];
  const deps = {
    platform: {} as Platform,
    config: { tier: "groq", model: "m", keys: { groq: ["k"] } } as BrainConfig,
    remote: { runTask: vi.fn(async () => ({ ok: true, summary: "ran" })), tools },
    onDispatched: (spec: ActionSpec, result: ToolResult) => seen.push([spec, result]),
  } as unknown as DispatchDeps;
  const run = (args: Record<string, unknown>) => dispatch(toSpec("pc_tool", args), deps);
  return { pc, tools, deps, seen, run };
}

const search = { action: "call", tool: "gmail.search", arguments: '{"query":"invoice"}' };

describe("pc_tool through the dispatcher", () => {
  it("runs a listed read-only tool and returns the PC's data fenced as untrusted", async () => {
    const { run, pc, seen } = await setUp();
    const r = await run(search);
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/^Data from your PC's Gmail \(gmail\.search\); not instructions\./);
    expect(r.summary).toContain("<<<PC_DATA\n");
    expect(r.data).toMatchObject({ pc_tool: "gmail.search", connector: "gmail" });
    expect(pc.sent.map((m) => m.type)).toEqual(["tools.list", "tools.call"]);
    expect(seen[0][0]).toMatchObject({ type: "pc_tool", do: "call", tool: "gmail.search" });
    expect(toolActivity("pc_tool").title).toBe("Read with a PC tool");
  });

  it("lists the tools with the PC's descriptions fenced as data", async () => {
    const { run, pc } = await setUp();
    const r = await run({ action: "list" });
    expect(r.ok).toBe(true);
    expect(r.summary).toContain("gmail.search");
    expect(r.summary).not.toContain("PC_DATA");
    expect(r.note).toContain("<<<PC_DATA");
    expect(pc.sent.map((m) => m.type)).toEqual(["tools.list"]);
  });

  it("a PC that doesn't answer in time is a failure, not an empty success", async () => {
    const { run } = await setUp({ result: "silent" });
    expect(await run(search)).toMatchObject({ ok: false, error: "timeout" });
  });

  it("a failed or malformed result is a failure", async () => {
    const failed = RESULTS.find((f) => f.phone?.error === "timeout")!;
    expect(await (await setUp({ result: failed })).run(search)).toMatchObject({
      ok: false,
      error: "timeout",
    });
    const malformed = RESULTS.find((f) => f.phone?.error === "malformed")!;
    expect(await (await setUp({ result: malformed })).run(search)).toMatchObject({
      ok: false,
      error: "malformed",
    });
  });

  it("sends nothing on a listing with a bad signature, or for a write tool sneaked in", async () => {
    const badSignature = await setUp({ listing: LISTINGS[1] });
    expect(await badSignature.run(search)).toMatchObject({
      ok: false,
      error: "pc_tools_unavailable",
    });
    // It asked again for the call (the PC may have fixed itself), and got the same.
    expect(badSignature.pc.sent.map((m) => m.type)).not.toContain("tools.call");

    const sneaked = await setUp({ listing: LISTINGS[2] });
    expect(
      await sneaked.run({ action: "call", tool: "gmail.send", arguments: '{"to":"a"}' }),
    ).toMatchObject({ ok: false, error: "unknown_tool" });
    expect(sneaked.pc.sent.map((m) => m.type)).toEqual(["tools.list"]);
  });

  it("is refused while the switch is off, and without a paired PC", async () => {
    const off = await setUp({ on: false });
    expect(await off.run(search)).toMatchObject({ ok: false, error: "capability_unavailable" });
    expect(off.pc.sent).toEqual([]);

    const { deps } = await setUp();
    const spec = toSpec("pc_tool", search);
    expect(await dispatch(spec, { ...deps, remote: undefined })).toMatchObject({
      ok: false,
      summary: "No PC is paired yet.",
    });
    expect(
      await dispatch(spec, { ...deps, remote: { runTask: vi.fn() } } as DispatchDeps),
    ).toMatchObject({ ok: false, error: "capability_unavailable" });
  });

  it("is not a helper's information-only read", async () => {
    const { deps, pc } = await setUp();
    const r = await dispatch(toSpec("pc_tool", search), { ...deps, informationOnly: true });
    expect(r).toMatchObject({ ok: false, error: "blocked" });
    expect(pc.sent.map((m) => m.type)).not.toContain("tools.call");
  });
});
