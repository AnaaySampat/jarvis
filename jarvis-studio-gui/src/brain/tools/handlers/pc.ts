/** Handlers for remote-controlling the paired Windows PC (over the wss:// link). */

import { agentMessage, PC_AGENT, type AgentMessage } from "../../agents";
import { emitToolActivity, taskProgress } from "../../toolActivity";
import type { Handler } from "./shared";

export const pcTask: Handler = async (spec, deps) => {
  const { remote } = deps;
  if (!remote) return { ok: false, summary: "No PC is paired yet." };
  // "research" only comes from the agent row (agents.ts); the model picks the two.
  const kind =
    spec.kind === "computer" || spec.kind === "research" || spec.kind === "auto"
      ? spec.kind
      : "browser";
  const goal = String(spec.goal ?? "");
  // The chat shows the hand-off: a picked PC agent gets the request ("handover", and
  // its result is the reply); the phone's turn asking one mid-turn gets its answer.
  const say = (m: AgentMessage) => deps.onAgentEvent?.({ event: "agent_message", data: { ...m } });
  const pcAgent = PC_AGENT[kind === "auto" ? "computer" : kind]!;
  say(agentMessage("phone", pcAgent, spec.picked ? "handover" : "ask", goal));
  let sequence = 0;
  const res = await remote.runTask(goal, kind, {
    onProgress: (event) => taskProgress(deps.onToolActivity, deps.toolActivity!, event, ++sequence),
    onApproval: (waiting) =>
      emitToolActivity(
        deps.onToolActivity,
        deps.toolActivity!,
        waiting ? "waiting_for_approval" : "running",
      ),
  });
  if (!spec.picked) {
    const found = (res.data as { findings?: unknown[] } | undefined)?.findings ?? [];
    say(agentMessage(pcAgent, "phone", "answer", res.summary, found));
  }
  return res;
};

/** The PC's read-only tools (remote/pcTools.ts). The client checks, sends, waits and
 *  fences; a failure comes back as one, never as an empty success. */
export const pcTool: Handler = (spec, { remote }) => {
  if (!remote) return { ok: false, summary: "No PC is paired yet." };
  const tools = remote.tools;
  if (!tools)
    return {
      ok: false,
      error: "capability_unavailable",
      summary: "Using your PC's read-only tools isn't available here.",
    };
  return spec.do === "call"
    ? tools.call(String(spec.tool ?? ""), String(spec.arguments ?? ""))
    : tools.list();
};

export const wakePc: Handler = (_spec, { remote }) => {
  if (!remote) return { ok: false, summary: "No PC is paired yet." };
  if (!remote.wake) return { ok: false, summary: "Waking the PC isn't available here." };
  return remote.wake();
};
