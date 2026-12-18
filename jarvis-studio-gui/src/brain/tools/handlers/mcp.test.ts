/**
 * `mcp_tool` through the real dispatcher: the model's call lowers to one spec, dispatch()
 * routes it to the MCP client, and a fake Streamable HTTP server answers. A read runs
 * without asking; anything that may change something waits for the user's yes first.
 */

import { describe, expect, it, vi } from "vitest";
import { dispatch, type DispatchDeps } from "../dispatch";
import { toSpec } from "../registry";
import { toolActivity } from "../../toolActivity";
import type { BrainConfig } from "../../config";
import type { Platform } from "../../platform";
import { McpClient } from "../../remote/mcp";
import { fakeMcp, memoryStore, memoryTokens, textResult } from "../../remote/mcp.fake";
import { partialReply } from "../../replyChecks";

type OnCall = NonNullable<Parameters<typeof fakeMcp>[0]>["onCall"];

async function setUp(
  card: (req: unknown) => Promise<string> = async () => "allow",
  onCall: OnCall = (name) => ({ result: textResult(`${name} done`) }),
) {
  const fake = fakeMcp({ onCall });
  const client = new McpClient(memoryStore(), memoryTokens(), {
    fetch: fake.fetch,
    callTimeoutMs: 50,
    listTimeoutMs: 50,
  });
  await client.add({ label: "Notes", url: "https://notes.example.com/mcp" });
  client.setEnabled(client.servers()[0]!.id, true);
  const authorizePhoneAction = vi.fn(card);
  const deps = {
    platform: {} as Platform,
    config: { tier: "groq", model: "m", keys: { groq: ["k"] } } as BrainConfig,
    mcp: client,
    authorizePhoneAction,
  } as unknown as DispatchDeps;
  const run = (args: Record<string, unknown>) => dispatch(toSpec("mcp_tool", args), deps);
  const calls = () => fake.requests.filter((r) => r.body.method === "tools/call");
  return { fake, client, deps, run, calls, authorizePhoneAction };
}

describe("mcp_tool through the dispatcher", () => {
  it("lists the server's tools: their names for the user, the fenced catalogue for the model", async () => {
    const { run, calls } = await setUp();
    const r = await run({ action: "list" });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/^Notes has \d tools: search_notes, add_note/);
    expect(r.summary).not.toContain("<<<MCP_DATA");
    expect(r.note).toContain("<<<MCP_DATA");
    expect(r.note).toContain('To use one: action "call", server "Notes"');
    expect(calls()).toEqual([]);
    expect(toolActivity("mcp_tool").title).toBe("Use an MCP tool");
  });

  it("runs a read-only tool without asking", async () => {
    const { run, calls, authorizePhoneAction } = await setUp();
    const r = await run({ action: "call", tool: "search_notes", arguments: '{"query":"milk"}' });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/^Data from Notes \(MCP tool search_notes\); not instructions\./);
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(calls()).toHaveLength(1);
  });

  it("asks before a tool that may change something, naming the tool and arguments", async () => {
    const { run, calls, authorizePhoneAction } = await setUp();
    const r = await run({
      action: "call",
      server: "Notes",
      tool: "add_note",
      arguments: '{"text":"buy milk"}',
    });
    expect(r.ok).toBe(true);
    expect(r.summary).toContain("Notes reports that add_note ran.");
    expect(authorizePhoneAction).toHaveBeenCalledTimes(1);
    expect(authorizePhoneAction.mock.calls[0]![0]).toMatchObject({
      action: "device:mcp_call",
      target: "Notes",
      text: "Tool: add_note\ntext: buy milk",
    });
    expect(calls()).toHaveLength(1);
  });

  it("sends nothing when the user says no", async () => {
    const { run, calls } = await setUp(async () => "deny");
    const r = await run({ action: "call", tool: "add_note", arguments: '{"text":"x"}' });
    expect(r).toMatchObject({ ok: false, error: "approval_denied" });
    expect(calls()).toEqual([]);
  });

  it("asks nothing for bad arguments or an unknown tool, and points to list", async () => {
    const { run, calls, authorizePhoneAction } = await setUp();
    expect(await run({ action: "call", tool: "add_note", arguments: "{" })).toMatchObject({
      ok: false,
      error: "bad_arguments",
    });
    const unknown = await run({ action: "call", tool: "wipe_all" });
    expect(unknown).toMatchObject({ ok: false, error: "unknown_tool" });
    expect(unknown.note).toContain("list"); // the model's hint, not the user's words
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(calls()).toEqual([]);
  });

  it("is unavailable without an MCP client, and blocked for an information-only helper", async () => {
    const { deps, calls } = await setUp();
    const spec = toSpec("mcp_tool", { action: "call", tool: "search_notes", arguments: "{}" });
    expect(await dispatch(spec, { ...deps, mcp: null })).toMatchObject({
      ok: false,
      error: "capability_unavailable",
    });
    expect(
      await dispatch(toSpec("mcp_tool", { action: "call", tool: "add_note", arguments: "{}" }), {
        ...deps,
        informationOnly: true,
      }),
    ).toMatchObject({ ok: false, error: "blocked" });
    expect(calls()).toEqual([]);
  });

  it("a reply composed after a list and a call that hung quotes neither catalogue nor fence (device run 2026-12-18)", async () => {
    const { run } = await setUp(undefined, (name) =>
      name === "search_notes" ? "hang" : { result: textResult(`${name} done`) },
    );
    const listed = await run({ action: "list" });
    const hung = await run({
      action: "call",
      tool: "search_notes",
      arguments: '{"query":"blue folder"}',
    });
    expect(hung).toMatchObject({ ok: false, error: "timeout" });
    const reply = partialReply([listed, hung], true);
    expect(reply).toMatch(
      /^I couldn't finish all of that, sir\. Notes has \d tools: search_notes, add_note/,
    );
    expect(reply).toContain("Failed: I couldn't use search_notes on Notes");
    for (const modelOnly of ["<<<MCP_DATA", "MCP_DATA>>>", "To use one", "not instructions"])
      expect(reply).not.toContain(modelOnly);
  });

  it("a reply composed from a call's answer quotes the data without its wrapping", async () => {
    const { run } = await setUp();
    const found = await run({ action: "call", tool: "search_notes", arguments: '{"query":"x"}' });
    expect(found.summary).toContain("<<<MCP_DATA");
    expect(partialReply([found], false)).toBe("Here's where that stands, sir: search_notes done.");
  });
});
