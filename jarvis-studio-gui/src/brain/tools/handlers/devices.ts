/**
 * Phone, PC and TV as one (MASTERPLAN idea 12, devices-v1, docs/DEVICES.md): the `devices`
 * and `device_plan` tools. Reached only through dispatch.ts.
 *
 * - `devices` `status` reads where each device is; it asks nothing.
 * - `devices` `continue_on_pc` / `send_to_pc` / `get_from_pc` act on the PC: each needs the
 *   switch "Let my phone and PC work together", then the phone's yes (approveDeviceAct),
 *   then reports exactly what the PC answered (remote/deviceLink.ts, core
 *   remote/devices.rs).
 * - `device_plan` checks a whole plan in the Rust core, then runs its steps in order, each
 *   through dispatch() again (`deps.dispatchStep`): a PC task through pc_task's own gate,
 *   a phone tool through the one dispatcher with its own approval, a hand-off or a file
 *   through `devices` with the phone's yes, a cast through tv_control, which asks its own
 *   (so a step asks once). The first step that fails or is declined stops it, and the
 *   reply says which steps ran.
 */

import type { ActionSpec, ToolResult } from "../../types";
import { approveDeviceAct } from "../../remote/deviceApproval";
import {
  checkPlan,
  devicesNote,
  extractUrl,
  fromStep,
  planReport,
  recentFiles,
  type DeviceLine,
  type PlanStep,
} from "../../remote/devices";
import { LINK_OFF } from "../../remote/deviceLink";
import { Tv } from "../../remote/tv";
import { hasTv, nativeCast, runCastControl, type CastTv } from "../../remote/cast";
import { screenText } from "../../assistScreen";
import { chatFile, receivedFile } from "../../chatFiles";
import { getArtifact, listArtifacts, type Artifact } from "../../artifacts";
import { pollShare } from "../../platform";
import { toolPalette, toSpec } from "../registry";
import { validateToolCall } from "../validation";
import { attachmentOf } from "./comms";
import type { DispatchDeps, Handler } from "./shared";

const NO_PC: ToolResult = { ok: false, error: "not_paired", summary: "No PC is paired yet." };
const NO_LINK: ToolResult = {
  ok: false,
  error: "capability_unavailable",
  summary: "Working across the phone and PC isn't available here.",
};

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${Math.max(bytes, 0)} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The link to the PC, or why there is none. */
function linkOf(deps: DispatchDeps) {
  if (!deps.remote) return { error: NO_PC } as const;
  const link = deps.remote.devices;
  if (!link) return { error: NO_LINK } as const;
  if (!link.on) return { error: LINK_OFF } as const;
  return { link } as const;
}

export const devicesTool: Handler = (spec, deps) => {
  switch (String(spec.do ?? "status")) {
    case "continue_on_pc":
      return continueOnPc(spec, deps);
    case "send_to_pc":
      return sendToPc(spec, deps);
    case "get_from_pc":
      return getFromPc(spec, deps);
    default:
      return status(deps);
  }
};

// ── status ──

async function status(deps: DispatchDeps): Promise<ToolResult> {
  const lines: DeviceLine[] = [{ kind: "phone", state: "this" }];
  const link = deps.remote?.devices;
  if (!deps.remote) lines.push({ kind: "pc", state: "not_paired" });
  else if (link) lines.push(await link.pcLine(true));
  else
    lines.push(
      deps.remote.online?.()
        ? { kind: "pc", state: "online", detail: "online" }
        : { kind: "pc", state: "offline", detail: "offline (not connected)" },
    );
  if (!deps.tv && deps.castTv) lines.push(await castLine(deps.castTv));
  else if (!deps.tv) lines.push({ kind: "tv", state: "not_set_up" });
  else {
    try {
      const r = await new Tv(deps.tv, (ms) => new Promise((res) => setTimeout(res, ms))).status();
      lines.push(
        r.ok
          ? {
              kind: "tv",
              state: /standby/i.test(r.summary) ? "standby" : "online",
              detail: r.summary.replace(/\.$/, ""),
            }
          : { kind: "tv", state: "unreachable", detail: r.summary.replace(/\.$/, "") },
      );
    } catch (err) {
      lines.push({
        kind: "tv",
        state: "unreachable",
        detail: String((err as Error)?.message ?? err).replace(/\.$/, ""),
      });
    }
  }
  const switchLine = deps.remote
    ? link?.on
      ? "“Let my phone and PC work together” is on: links, text and files can move between them."
      : "“Let my phone and PC work together” is off (Settings ▸ Devices ▸ Your PC): nothing moves between them until the user turns it on."
    : "";
  return { ok: true, summary: [devicesNote(lines), switchLine].filter(Boolean).join("\n") };
}

/** A TV set up only as a Google Cast device (remote/cast.ts): its status, read back from
 *  the device. A status read asks nothing, so the approval it is given is never used. */
async function castLine(tv: CastTv): Promise<DeviceLine> {
  const r = await runCastControl(tv, "status", "", "", {
    ...nativeCast,
    approve: async () => ({ ok: false, result: { ok: false, summary: "Nothing was asked." } }),
  }).catch((err: unknown) => ({ ok: false, summary: String((err as Error)?.message ?? err) }));
  const detail = r.summary.replace(/\.$/, "");
  return { kind: "tv", state: r.ok ? "online" : "unreachable", detail };
}

// ── continue_on_pc ──

/** What "this" is, in order: the model's own url/text, a link on the screen JARVIS read
 *  (only a link is taken from it), the last link shared to JARVIS, JARVIS's last reply. */
async function resolveThis(
  spec: ActionSpec,
  deps: DispatchDeps,
): Promise<{ kind: "url" | "text"; url?: string; text?: string; from: string } | ToolResult> {
  const url = String(spec.url ?? "").trim();
  const text = String(spec.text ?? "").trim();
  if (url) {
    // The core checks the link again before it goes (remote.handoff_offer).
    if (!/^https?:\/\/\S+$/i.test(url))
      return {
        ok: false,
        error: "bad_request",
        summary: "Only an http or https link can be opened on your PC, so nothing was sent.",
      };
    return { kind: "url", url: url.replace(/^https?/i, (m) => m.toLowerCase()), from: "" };
  }
  if (text) return { kind: "text", text, from: "" };
  const onScreen = screenText();
  const screenUrl = onScreen ? extractUrl(onScreen) : null;
  if (screenUrl) return { kind: "url", url: screenUrl, from: "the link on the screen I read" };
  const shared = await pollShare().catch(() => null);
  const sharedUrl = shared?.text ? extractUrl(shared.text) : null;
  if (sharedUrl) return { kind: "url", url: sharedUrl, from: "the link last shared to JARVIS" };
  const turns = await deps.memory.recentTurns(6).catch(() => []);
  const reply = [...turns]
    .reverse()
    .find((t) => t.role === "assistant" && String(t.content ?? "").trim());
  if (reply)
    return {
      kind: "text",
      text: String(reply.content).trim().slice(0, 20_000),
      from: "my last reply",
    };
  return {
    ok: false,
    error: "nothing_to_hand_over",
    summary:
      "I couldn't tell what “this” is: there's no link on screen or shared, and no reply of mine to hand over. Nothing was sent.",
  };
}

async function continueOnPc(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const got = linkOf(deps);
  if ("error" in got) return got.error!;
  const what = await resolveThis(spec, deps);
  if ("ok" in what) return what;
  const title = String(spec.title ?? "").trim();
  const shown = what.kind === "url" ? what.url! : clip(what.text!, 300);
  const yes = await approveDeviceAct(deps, {
    target: "pc",
    act: what.kind === "url" ? "handoff_url" : "handoff_text",
    title: what.kind === "url" ? "Open this on your PC?" : "Show this text on your PC?",
    body: `${shown}${what.from ? `\n(${what.from})` : ""}`,
    reason:
      what.kind === "url"
        ? `open ${clip(what.url!, 120)} in your PC's browser`
        : "show the text on your PC and put it on its clipboard",
    targetLabel: "your PC",
  });
  if (!yes.ok) return yes.result;
  const r = await got.link.handOff({ kind: what.kind, url: what.url, text: what.text, title });
  return what.from && r.ok ? { ...r, summary: `${r.summary} (It was ${what.from}.)` } : r;
}

// ── send_to_pc ──

/** The file "send this to my PC" names: a file JARVIS made (id or exact title), a file the
 *  user attached in this chat (its name), or "this" (the newest of those). Never a path. */
async function resolveFile(ref: string): Promise<{ name: string; bytes: Uint8Array } | ToolResult> {
  const want = ref.trim() || "this";
  if (/[\\/]|^[A-Za-z]:|^(?:file|content):/i.test(want))
    return {
      ok: false,
      error: "bad_request",
      summary:
        "I send only files JARVIS made or ones attached in this chat, named by name, never a path. Nothing was sent.",
    };
  const artifact = async (a: Artifact) => {
    const out = attachmentOf(a);
    return { name: out.name, bytes: new TextEncoder().encode(out.content) };
  };
  const deictic = ["this", "it", "that"].includes(want.toLowerCase());
  if (!deictic) {
    const byId = await getArtifact(want).catch(() => undefined);
    if (byId) return artifact(byId);
    const all = await listArtifacts().catch(() => [] as Artifact[]);
    const byTitle = all.find((a) => a.title.trim().toLowerCase() === want.toLowerCase());
    if (byTitle) return artifact(byTitle);
  }
  const attached = chatFile(want);
  if (attached)
    return { name: attached.name, bytes: new Uint8Array(await attached.blob.arrayBuffer()) };
  if (deictic) {
    const recent = (await listArtifacts().catch(() => [] as Artifact[]))[0];
    if (recent && Date.now() - recent.updated < 30 * 60_000) return artifact(recent);
  }
  if (receivedFile(want))
    return {
      ok: false,
      error: "already_on_pc",
      summary: "That file came from your PC, so it's already there. Nothing was sent.",
    };
  return {
    ok: false,
    error: "file_not_found",
    summary: `I can't find “${clip(want, 80)}” among the files JARVIS made or the ones attached in this chat, so nothing was sent.`,
  };
}

async function sendToPc(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const got = linkOf(deps);
  if ("error" in got) return got.error!;
  const file = await resolveFile(String(spec.file ?? ""));
  if ("ok" in file) return file;
  const yes = await approveDeviceAct(deps, {
    target: "pc",
    act: "send_file",
    title: `Send ${clip(file.name, 60)} to your PC?`,
    body: `${file.name} (${sizeLabel(file.bytes.length)}), saved in Downloads\\JARVIS on your PC`,
    reason: `send ${clip(file.name, 80)} to your PC`,
    targetLabel: "your PC",
  });
  if (!yes.ok) return yes.result;
  return got.link.sendFile({ name: file.name, bytes: file.bytes, note: "From your phone" });
}

// ── get_from_pc ──

async function getFromPc(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const got = linkOf(deps);
  if ("error" in got) return got.error!;
  const id = String(spec.artifact_id ?? "")
    .trim()
    .replace(/^\[?file:/, "")
    .replace(/\]$/, "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id))
    return {
      ok: false,
      error: "bad_request",
      summary:
        "That isn't a file id your PC listed. List its recent files with pc_tool call files.recent first; nothing was fetched.",
    };
  const name = clip(
    String(spec.name ?? "")
      .replace(/[\u0000-\u001f]/g, " ")
      .trim(),
    120,
  );
  const yes = await approveDeviceAct(deps, {
    target: "pc",
    act: "get_file",
    title: "Bring a file from your PC to the phone?",
    body: name ? `“${name}”, as your PC listed it` : `The file your PC listed as ${id}`,
    reason: "copy the file from your PC into Download/JARVIS on this phone",
    targetLabel: "your PC",
  });
  if (!yes.ok) return yes.result;
  const r = await got.link.pull(id);
  const { file: _file, ...result } = r;
  void _file;
  return result;
}

// ── device_plan ──

type Made = { kind: "artifact"; id: string } | { kind: "received"; name: string };

/** Each `{"from_step": n}` in a phone tool's arguments, replaced by that step's file. */
function withFiles(value: unknown, made: Map<number, Made>): unknown {
  const n = fromStep(value);
  if (n != null) {
    const m = made.get(n);
    return m ? (m.kind === "artifact" ? m.id : m.name) : "";
  }
  if (Array.isArray(value)) return value.map((v) => withFiles(v, made));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withFiles(v, made)]));
  return value;
}

export const devicePlan: Handler = async (spec, deps) => {
  if (deps.onlyTools)
    return {
      ok: false,
      error: "blocked",
      summary: "A plan across devices can only be started on the phone.",
    };
  const run = deps.dispatchStep;
  if (!run)
    return { ok: false, error: "blocked", summary: "A plan across devices can't run here." };
  const link = deps.remote?.devices ?? null;
  const verdict = checkPlan(String(spec.steps ?? ""), {
    pcPaired: Boolean(deps.remote),
    pcOnline: Boolean(deps.remote?.online?.() ?? deps.remote),
    linkOn: Boolean(link?.on),
    tvPaired: hasTv(deps),
  });
  if (!verdict.ok)
    return {
      ok: false,
      error: "bad_plan",
      summary: `I didn't run any of the plan: ${verdict.reason ?? "it didn't check out"}.`,
    };
  const startedAt = Date.now();
  const made = new Map<number, Made>();
  const outcomes: { step: number; ok: boolean; summary: string }[] = [];
  for (const step of verdict.steps) {
    if (deps.signal?.aborted) break;
    const r = await runStep(step, deps, run, made, startedAt).catch((err): ToolResult => ({
      ok: false,
      summary: `It stopped with an error: ${String((err as Error)?.message ?? err)}`,
    }));
    outcomes.push({ step: step.step, ok: r.ok, summary: r.summary });
    if (!r.ok) break;
  }
  const report = planReport(verdict.outline, outcomes);
  return { ...report, data: { steps: outcomes } };
};

async function runStep(
  step: PlanStep,
  deps: DispatchDeps,
  run: (spec: ActionSpec, step: number) => Promise<ToolResult>,
  made: Map<number, Made>,
  startedAt: number,
): Promise<ToolResult> {
  const a = step.args;
  const n = step.step;
  switch (step.kind) {
    case "pc.task":
      return run({ type: "pc_task", goal: String(a.goal), kind: String(a.where) }, n);
    case "pc.tool":
      return run(
        {
          type: "pc_tool",
          do: "call",
          tool: String(a.tool),
          arguments: JSON.stringify(a.arguments ?? {}),
        },
        n,
      );
    case "pc.get_newest_file": {
      const hours = Math.min(168, Math.max(1, Math.ceil((Date.now() - startedAt) / 3_600_000)));
      const query = String(a.query ?? "");
      const listed = await run(
        {
          type: "pc_tool",
          do: "call",
          tool: "files.recent",
          arguments: JSON.stringify({
            ...(query ? { query } : {}),
            since_hours: hours,
            max_results: 20,
          }),
        },
        n,
      );
      if (!listed.ok) return listed;
      // A little slack for the two clocks; a file older than the plan isn't "the newest".
      const since = startedAt - 120_000;
      const dated = recentFiles(listed.summary)
        .map((f) => ({ ...f, at: Date.parse(f.modified) }))
        .filter((f) => Number.isFinite(f.at));
      const fresh = dated.filter((f) => f.at >= since).sort((x, y) => y.at - x.at);
      if (!fresh.length)
        return {
          ok: false,
          error: "no_new_file",
          summary: dated.length
            ? `No file on your PC${query ? ` matching “${clip(query, 60)}”` : ""} is newer than the start of this plan, so nothing was fetched.`
            : "I couldn't tell from your PC's list which file is newest, so nothing was fetched.",
        };
      const pick = fresh[0]!;
      const r = await run(
        { type: "devices", do: "get_from_pc", artifact_id: pick.artifactId, name: pick.name },
        n,
      );
      const saved = (r.data as { file?: { name?: string } } | undefined)?.file?.name;
      if (r.ok && saved) made.set(n, { kind: "received", name: saved });
      return r;
    }
    case "pc.open":
      return run({ type: "devices", do: "continue_on_pc", url: String(a.url) }, n);
    case "pc.send_file": {
      const ref = fromStep(a.file);
      const m = ref != null ? made.get(ref) : undefined;
      if (ref != null && !m) return { ok: false, summary: `Step ${ref} left no file to send.` };
      const file = m ? (m.kind === "artifact" ? m.id : m.name) : String(a.file);
      return run({ type: "devices", do: "send_to_pc", file }, n);
    }
    case "phone.tool": {
      const tool = String(a.tool);
      const args = withFiles(a.args ?? {}, made) as Record<string, unknown>;
      const palette = toolPalette(deps.config, {
        pcPaired: Boolean(deps.remote),
        pcOnline: Boolean(deps.remote?.online?.() ?? deps.remote),
        pcTools: deps.remote?.tools?.available() ?? [],
        tvPaired: hasTv(deps),
        mcpServers: deps.mcp?.palette() ?? [],
      });
      if (!palette.some((d) => d.name === tool))
        return {
          ok: false,
          error: "unknown_tool",
          summary: `This phone has no tool called ${clip(tool, 48)} it can use here.`,
        };
      const invalid = validateToolCall({ id: `plan_${n}`, name: tool, args }, palette);
      if (invalid) return invalid;
      const r = await run(toSpec(tool, args), n);
      const artifact = (r.data as { artifact?: { id?: string } } | undefined)?.artifact?.id;
      if (r.ok && artifact) made.set(n, { kind: "artifact", id: artifact });
      return r;
    }
    case "tv.cast": {
      // tv_control asks the device approval itself, with what it resolved "this" or the
      // link to (handlers/tv.ts, remote/cast.ts): asking here as well asked twice.
      const what = String(a.what ?? "this");
      return run({ type: "tv_control", do: "cast", target: what === "this" ? "" : what }, n);
    }
    default:
      return { ok: false, summary: `Step ${n} is of a kind this phone can't run.` };
  }
}
