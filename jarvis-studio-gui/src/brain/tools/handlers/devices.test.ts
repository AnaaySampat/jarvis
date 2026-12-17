/**
 * `devices` and `device_plan` through the real dispatcher, against a fake PC speaking
 * devices-v1: the status asks nothing; every act waits for the phone's yes and reports
 * exactly what the PC said; a plan is checked whole first and stops at the first no.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatch, type DispatchDeps } from "../dispatch";
import { FROM_PC_TOOLS, FROM_TELEGRAM_TOOLS, FROM_WHATSAPP_TOOLS, toSpec } from "../registry";
import { toolActivity } from "../../toolActivity";
import type { BrainConfig } from "../../config";
import type { Platform } from "../../platform";
import { DeviceLinkClient } from "../../remote/deviceLink";
import { ISSUED, fakeDeviceNative, fakeDevicePc } from "../../remote/deviceLink.fake";
import type { FakeDevicePcOptions } from "../../remote/deviceLink.fake";
import { memoryKV } from "../../remote/pcTools.fake";
import { forgetFiles, rememberChatFile } from "../../chatFiles";

type Answer = "allow" | "deny";

async function setUp(
  opts: FakeDevicePcOptions & { on?: boolean; answers?: Answer[]; onlyTools?: boolean } = {},
) {
  const pc = fakeDevicePc(opts);
  const nat = fakeDeviceNative();
  const link = pc.attach(
    new DeviceLinkClient(pc.link, memoryKV(), {
      now: () => ISSUED + 1_000,
      native: nat.native,
      replyTimeoutMs: 40,
      idleMs: 40,
      helloEveryMs: 0,
    }),
  );
  if (opts.on !== false) await link.setOn(true);
  pc.sent.length = 0;
  const answers = [...(opts.answers ?? [])];
  const authorizePhoneAction = vi.fn(async (_req: unknown) => answers.shift() ?? "deny");
  const deps = {
    platform: {} as Platform,
    config: { tier: "groq", model: "m", keys: { groq: ["k"] } } as BrainConfig,
    remote: {
      runTask: vi.fn(async () => ({ ok: true, summary: "ran" })),
      devices: link,
      online: () => true,
    },
    memory: {
      recentTurns: vi.fn(async () => [
        { role: "user", content: "summarise chapter 4" },
        { role: "assistant", content: "Chapter 4 is about rotational motion." },
      ]),
    },
    authorizePhoneAction,
    ...(opts.onlyTools ? { onlyTools: ["devices"] } : {}),
  } as unknown as DispatchDeps;
  const run = (tool: string, args: Record<string, unknown>) => dispatch(toSpec(tool, args), deps);
  return { pc, nat, link, deps, run, authorizePhoneAction };
}

afterEach(() => forgetFiles());

describe("devices status", () => {
  it("reads every device and asks nothing", async () => {
    const { run, authorizePhoneAction } = await setUp();
    const r = await run("devices", { action: "status" });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/online, you're at it/);
    expect(r.summary).toMatch(/is on: links, text and files can move/);
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(toolActivity("devices").title).toBe("Use your devices");
  });

  it("says when the switch is off", async () => {
    const { run } = await setUp({ on: false });
    const r = await run("devices", { action: "status" });
    expect(r.summary).toMatch(/is off \(Settings ▸ Devices ▸ Your PC\)/);
  });
});

describe("continue_on_pc", () => {
  it("asks first, then reports what the PC said", async () => {
    const { run, pc, authorizePhoneAction } = await setUp({ answers: ["allow"] });
    const r = await run("devices", {
      action: "continue_on_pc",
      url: "https://school.example/c.pdf",
    });
    expect(r.ok).toBe(true);
    expect(authorizePhoneAction).toHaveBeenCalledTimes(1);
    expect(authorizePhoneAction.mock.calls[0][0]).toMatchObject({
      action: "device:handoff_url",
      target: "your PC",
    });
    expect(pc.types()).toEqual(["handoff.offer"]);
    expect(pc.invalid).toEqual([]);
  });

  it("sends nothing on a no", async () => {
    const { run, pc } = await setUp({ answers: ["deny"] });
    const r = await run("devices", { action: "continue_on_pc", url: "https://a.example" });
    expect(r).toMatchObject({ ok: false, error: "approval_denied" });
    expect(pc.sent).toEqual([]);
  });

  it("refuses without asking while the switch is off", async () => {
    const { run, authorizePhoneAction, pc } = await setUp({ on: false, answers: ["allow"] });
    const r = await run("devices", { action: "continue_on_pc", url: "https://a.example" });
    expect(r).toMatchObject({ ok: false, error: "capability_unavailable" });
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(pc.sent).toEqual([]);
  });

  it("hands over the last reply when there's no link, and says so", async () => {
    const { run, pc } = await setUp({ answers: ["allow"] });
    const r = await run("devices", { action: "continue_on_pc" });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/It was my last reply/);
    expect(pc.sent[0].data).toMatchObject({
      kind: "text",
      text: "Chapter 4 is about rotational motion.",
    });
  });

  it("reports a refusal from the PC as a refusal", async () => {
    const { run } = await setUp({ answers: ["allow"], handoff: "refused" });
    const r = await run("devices", { action: "continue_on_pc", url: "https://a.example" });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/refused/);
  });
});

describe("send_to_pc and get_from_pc", () => {
  it("sends a file attached in this chat after the yes", async () => {
    const { run, pc } = await setUp({ answers: ["allow"] });
    rememberChatFile("notes.txt", new Blob(["hello PC"]));
    const r = await run("devices", { action: "send_to_pc", file: "notes.txt" });
    expect(r.ok).toBe(true);
    const id = String(
      (pc.sent.find((m) => m.type === "artifact.offer")!.data.manifest as { artifact_id: string })
        .artifact_id,
    );
    expect(new TextDecoder().decode(pc.received[id])).toBe("hello PC");
    expect(pc.invalid).toEqual([]);
  });

  it("never sends a path, and doesn't ask for one", async () => {
    const { run, authorizePhoneAction, pc } = await setUp({ answers: ["allow"] });
    const r = await run("devices", { action: "send_to_pc", file: "/sdcard/Download/x.pdf" });
    expect(r).toMatchObject({ ok: false, error: "bad_request" });
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(pc.sent).toEqual([]);
  });

  it("fetches a file by the id the PC listed, after the yes", async () => {
    const bytes = new TextEncoder().encode("%PDF circular");
    const { run, nat, authorizePhoneAction } = await setUp({
      answers: ["allow"],
      files: { art_golden_1: { filename: "circular.pdf", bytes } },
    });
    const r = await run("devices", {
      action: "get_from_pc",
      artifact_id: "[file:art_golden_1]",
      name: "circular.pdf",
    });
    expect(r.ok).toBe(true);
    expect(authorizePhoneAction.mock.calls[0][0]).toMatchObject({ action: "device:get_file" });
    expect(nat.saved.map((s) => s.name)).toEqual(["circular.pdf"]);
    expect(r).not.toHaveProperty("file");
  });
});

describe("device_plan", () => {
  const two = JSON.stringify([
    { kind: "pc.open", url: "https://a.example/1" },
    { kind: "pc.open", url: "https://a.example/2" },
  ]);

  it("runs each step in order, each with its own yes", async () => {
    const { run, pc, authorizePhoneAction } = await setUp({ answers: ["allow", "allow"] });
    const r = await run("device_plan", { steps: two });
    expect(r.ok).toBe(true);
    expect(authorizePhoneAction).toHaveBeenCalledTimes(2);
    expect(pc.sent.map((m) => m.data.url)).toEqual(["https://a.example/1", "https://a.example/2"]);
  });

  it("stops at the first no and says which steps ran", async () => {
    const { run, pc } = await setUp({ answers: ["deny", "allow"] });
    const r = await run("device_plan", { steps: two });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/^The plan stopped at step 1/);
    expect(pc.sent).toEqual([]);
  });

  it("runs none of a plan that doesn't check out", async () => {
    const { run, authorizePhoneAction, pc } = await setUp({ answers: ["allow"] });
    const r = await run("device_plan", {
      steps: JSON.stringify([
        { kind: "pc.open", url: "https://a.example" },
        { kind: "pc.send_file", file: "C:\\Users\\x\\secret.txt" },
      ]),
    });
    expect(r).toMatchObject({ ok: false, error: "bad_plan" });
    expect(r.summary).toMatch(/never a path/);
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(pc.sent).toEqual([]);
  });

  it("can name an enabled MCP server's tool as a phone step", async () => {
    const { run, deps } = await setUp();
    const prepare = vi.fn(async () => ({
      ready: true as const,
      server: {
        id: "s1",
        label: "Notes",
        url: "https://n.example/mcp",
        enabled: true,
        hasToken: false,
      },
      tool: {
        name: "search",
        title: "",
        description: "",
        readOnly: true,
        why: "",
        inputSchema: {},
      },
      arguments: {},
      mayChange: false,
      summary: "search Notes",
    }));
    const mcpRun = vi.fn(async () => ({ ok: true, summary: "3 notes found." }));
    deps.mcp = {
      palette: () => [{ label: "Notes", tools: null }],
      list: vi.fn(),
      prepare,
      run: mcpRun,
    } as unknown as NonNullable<DispatchDeps["mcp"]>;
    const r = await run("device_plan", {
      steps: JSON.stringify([
        {
          kind: "phone.tool",
          tool: "mcp_tool",
          args: { action: "call", server: "Notes", tool: "search", arguments: "{}" },
        },
      ]),
    });
    expect(r.ok).toBe(true);
    expect(prepare).toHaveBeenCalledWith("Notes", "search", "{}");
    expect(mcpRun).toHaveBeenCalledTimes(1);
  });

  it("is never offered to a turn from the PC, WhatsApp or Telegram", () => {
    for (const set of [FROM_PC_TOOLS, FROM_WHATSAPP_TOOLS, FROM_TELEGRAM_TOOLS]) {
      expect(set.has("device_plan")).toBe(false);
      expect(set.has("devices")).toBe(false);
    }
  });

  it("is never run for a turn from the PC or a chat app", async () => {
    const { run, authorizePhoneAction } = await setUp({ answers: ["allow"], onlyTools: true });
    const r = await run("device_plan", { steps: two });
    expect(r).toMatchObject({ ok: false, error: "blocked" });
    expect(authorizePhoneAction).not.toHaveBeenCalled();
  });
});
