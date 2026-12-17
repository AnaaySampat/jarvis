/** The user's MCP servers (remote/mcp.ts). The client checks the server, the tool and the
 *  arguments; a tool that may change something waits for the user's yes here (the device
 *  approval, devices-v1) before anything is sent; a read runs without asking. A failure
 *  comes back as one, never as an empty success. */

import { approveDeviceAct } from "../../remote/deviceApproval";
import type { Handler } from "./shared";

export const mcpTool: Handler = async (spec, deps) => {
  const mcp = deps.mcp;
  if (!mcp)
    return {
      ok: false,
      error: "capability_unavailable",
      summary: "MCP servers aren't available here.",
    };
  const server = String(spec.server ?? "");
  if (spec.do !== "call") return mcp.list(server);
  const call = await mcp.prepare(server, String(spec.tool ?? ""), String(spec.arguments ?? ""));
  if (!call.ready) return call.result;
  if (call.mayChange) {
    const label = call.server.label;
    const yes = await approveDeviceAct(deps, {
      target: "mcp",
      act: "mcp_call",
      title: `Run ${call.tool.name} on ${label}?`,
      body: call.summary,
      // The card reads "JARVIS wants to <reason>.": a verb phrase, no full stop of its own.
      reason: `run ${call.tool.name} on ${label}, your MCP server, which may change something there`,
      targetLabel: label,
    });
    if (!yes.ok) return yes.result;
  }
  return mcp.run(call);
};
