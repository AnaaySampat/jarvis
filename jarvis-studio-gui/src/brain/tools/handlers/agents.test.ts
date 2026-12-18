import { describe, expect, it, vi } from "vitest";
import type { DispatchDeps } from "../dispatch";

const ladder = vi.hoisted(() => ({ reply: vi.fn() }));
vi.mock("../../ask", () => ({
  chatOverLadder: (
    _messages: unknown,
    _tools: unknown,
    _config: unknown,
    _onFallback: unknown,
    opts: { onAttempt?: (line: string) => void },
  ) => ladder.reply(opts),
}));
// The writer alone: what makeArtifact makes of its answer is artifacts.test.ts's.
vi.mock("../../artifacts", () => ({
  editArtifact: vi.fn(),
  makeArtifact: async (_ask: unknown, write: (m: unknown[]) => Promise<string>) =>
    write([]).then(
      (text) => ({ ok: true, summary: text }),
      (e: Error) => ({ ok: false, summary: e.message }),
    ),
}));

import { artifact } from "./agents";

const spec = { type: "artifact", kind: "page", title: "Test", request: "a short page" };
const deps = { config: {} } as unknown as DispatchDeps;

describe("make_artifact's writer", () => {
  it("never keeps a page cut off at the model's limit, and names the model that cut it", async () => {
    ladder.reply.mockImplementation(async (opts: { onAttempt?: (l: string) => void }) => {
      opts.onAttempt?.("z-ai/glm-5.3:free ok 4.2s");
      return { text: "<!DOCTYPE html><html><bo", toolCalls: [], cutOff: true };
    });
    await expect(artifact(spec, deps)).resolves.toEqual({
      ok: false,
      summary: "the model (z-ai/glm-5.3:free) ran out of room before the end",
    });
  });

  it("keeps a page that ended", async () => {
    ladder.reply.mockResolvedValue({ text: "<p>JARVIS test</p>", toolCalls: [] });
    await expect(artifact(spec, deps)).resolves.toEqual({
      ok: true,
      summary: "<p>JARVIS test</p>",
    });
  });
});
