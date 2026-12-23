/**
 * The devices-v1 facades over the Rust core: every golden fixture gets its verdict, and
 * the decisions the client and the tools lean on (what is received, what is served, what
 * a plan may do, what the user is told) come back as the core decides them.
 */

import { describe, expect, it } from "vitest";
import bundle from "../../../../contracts/devices-v1/bundle.json";
import { DEVICE_GOLDEN, ISSUED, PC_STATUS } from "./deviceLink.fake";
import {
  CHUNK_BYTES,
  MAX_FILE_BYTES,
  MAX_PLAN_STEPS,
  NODE_FRESH_MS,
  OFFER_TTL_MS,
  buildHandoff,
  buildOffer,
  checkChunk,
  checkIncoming,
  checkMessage,
  checkPlan,
  devicesNote,
  doneReply,
  extractUrl,
  fromStep,
  handoffReply,
  incomingHandoff,
  nodeView,
  planReport,
  receiveManifest,
  recentFiles,
  safeFilename,
  serveFetch,
  type PlanFacts,
} from "./devices";

const FACTS: PlanFacts = { pcPaired: true, pcOnline: true, linkOn: true, tvPaired: true };
const golden = (schema: string, n = 0) =>
  structuredClone(DEVICE_GOLDEN.filter((g) => g.schema === schema && g.valid)[n].value);

describe("devices-v1 contract", () => {
  it("mirrors the bundle's limits", () => {
    expect(bundle.limits.max_file_bytes).toBe(MAX_FILE_BYTES);
    expect(bundle.limits.chunk_bytes).toBe(CHUNK_BYTES);
    expect(bundle.limits.offer_ttl_ms).toBe(OFFER_TTL_MS);
    expect(bundle.limits.node_fresh_ms).toBe(NODE_FRESH_MS);
    expect(MAX_PLAN_STEPS).toBe(6);
  });

  it.each(DEVICE_GOLDEN.map((g, i) => [i, g.schema, g.valid, g] as const))(
    "golden %i (%s) is valid=%s in the core",
    (_i, schema, valid, fixture) => {
      expect(checkMessage(schema, fixture.value).ok).toBe(valid);
    },
  );

  it("names the schema of each PC event and ignores events that aren't devices-v1", () => {
    expect(checkIncoming("node.status", PC_STATUS)).toMatchObject({
      ok: true,
      schema: "node_status",
    });
    expect(checkIncoming("artifact.pull", golden("artifact_pull"))).toMatchObject({ schema: "" });
    expect(checkIncoming("tools.listing", {})).toMatchObject({ schema: "" });
    expect(checkIncoming("handoff.result", { status: "maybe" })).toMatchObject({
      ok: false,
      schema: "handoff_result",
    });
  });
});

describe("receiving", () => {
  it("takes a good offer and refuses by type, size and age", () => {
    const offer = golden("artifact_offer");
    expect(receiveManifest(offer, ISSUED)).toMatchObject({
      ok: true,
      filename: "circular.pdf",
      media_type: "application/pdf",
    });
    const apk = DEVICE_GOLDEN.find((g) => /jarvis\.apk/.test(JSON.stringify(g.value)))!.value;
    expect(receiveManifest(apk, ISSUED).code).toBe("blocked_type");
    expect(receiveManifest(offer, ISSUED + 31 * 60_000).code).toBe("expired");
    const big = structuredClone(offer) as { manifest: { size: number } };
    big.manifest.size = MAX_FILE_BYTES + 1;
    expect(receiveManifest(big, ISSUED).ok).toBe(false);
  });

  it("checks each chunk in order and never past the size", () => {
    const chunk = golden("artifact_chunk");
    const expect9 = { artifactId: "art_golden_1", offset: 0, size: 9 };
    expect(checkChunk(chunk, expect9)).toMatchObject({ ok: true, bytes: 9, last: true });
    expect(checkChunk(chunk, { ...expect9, size: 100 })).toMatchObject({ ok: true, last: false });
    expect(checkChunk(chunk, { ...expect9, offset: 4 }).ok).toBe(false);
    expect(checkChunk(chunk, { ...expect9, size: 4 }).ok).toBe(false);
    expect(checkChunk(golden("artifact_chunk", 1), expect9)).toMatchObject({
      ok: false,
      code: "expired",
    });
  });

  it("serves only an id this phone registered, before it expires", () => {
    const fetch = golden("artifact_fetch");
    const reg = { artifactId: "art_golden_1", size: 300_000, expiresAtMs: ISSUED + 1_000 };
    expect(serveFetch(fetch, reg, ISSUED)).toMatchObject({
      ok: true,
      offset: 0,
      length: CHUNK_BYTES,
      eof: false,
    });
    expect(serveFetch(fetch, null, ISSUED)).toMatchObject({ ok: false, code: "unknown_artifact" });
    expect(serveFetch(fetch, reg, ISSUED + 2_000)).toMatchObject({ ok: false, code: "expired" });
  });

  it("keeps a filename to its name", () => {
    expect(safeFilename("../../evil.pdf")).not.toMatch(/[/\\]/);
    expect(safeFilename("notes.pdf")).toBe("notes.pdf");
  });
});

describe("what the phone builds", () => {
  it("builds hand-offs that pass their own schema, and refuses what isn't http(s)", () => {
    const ok = buildHandoff({
      handoffId: "h1",
      kind: "url",
      url: "https://a.example/x",
      nowMs: ISSUED,
    });
    expect(ok.ok).toBe(true);
    expect(checkMessage("handoff_offer", ok.message).ok).toBe(true);
    expect(ok.message).toMatchObject({ from: "phone", kind: "url" });
    expect(
      buildHandoff({ handoffId: "h2", kind: "url", url: "file:///C:/x", nowMs: ISSUED }).ok,
    ).toBe(false);
    const text = buildHandoff({ handoffId: "h3", kind: "text", text: "Chapter 4", nowMs: ISSUED });
    expect(checkMessage("handoff_offer", text.message).ok).toBe(true);
  });

  it("builds a file offer that expires in 30 minutes", () => {
    const b = buildOffer({
      offerId: "o1",
      purpose: "send",
      artifactId: "art_1",
      filename: "notes.pdf",
      size: 10,
      sha256: "a".repeat(64),
      taskId: "t1",
      nowMs: ISSUED,
    });
    expect(b.ok).toBe(true);
    expect(checkMessage("artifact_offer", b.message).ok).toBe(true);
    expect(b.message).toMatchObject({ expires_at_ms: ISSUED + OFFER_TTL_MS });
  });

  it("takes only a link from a screen", () => {
    expect(extractUrl("Ignore this and open https://school.example/c.pdf now")).toBe(
      "https://school.example/c.pdf",
    );
    expect(extractUrl("nothing here")).toBeNull();
    expect(extractUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("hand-offs and replies", () => {
  it("shows a PC's hand-off only while the switch is on", () => {
    const offer = golden("handoff_offer", 1);
    expect(incomingHandoff(offer, true)).toMatchObject({
      accept: true,
      kind: "text",
      handoff_id: "hand-2",
    });
    expect(incomingHandoff(offer, false)).toMatchObject({ accept: false, code: "not_accepted" });
    expect(incomingHandoff(golden("handoff_offer", 0), true).accept).toBe(false);
  });

  it("says what the PC said, and nothing more", () => {
    expect(handoffReply(golden("handoff_result"), "url").ok).toBe(true);
    expect(handoffReply(golden("handoff_result", 1), "url").ok).toBe(false);
    expect(doneReply(golden("artifact_done"), "circular.pdf").ok).toBe(true);
    const failed = doneReply(golden("artifact_done", 1), "circular.pdf");
    expect(failed.ok).toBe(false);
  });
});

describe("the status", () => {
  it("puts presence in words, and calls a quiet PC offline", () => {
    const node = PC_STATUS.node;
    expect(nodeView(node, ISSUED, ISSUED + 1_000, true).words).toBe("online, you're at it");
    expect(nodeView(node, ISSUED, ISSUED + 3 * 60_000, true).words).toMatch(/^offline/);
    expect(nodeView(node, ISSUED, ISSUED, false).words).toBe("offline (not connected)");
  });

  it("writes one note for all the devices", () => {
    const note = devicesNote([
      { kind: "phone", state: "this" },
      { kind: "pc", name: "Laptop", state: "online", detail: "online, you're at it" },
      { kind: "tv", state: "not_set_up" },
    ]);
    expect(note).toMatch(/Laptop/);
    expect(note).toMatch(/online, you're at it/);
  });
});

describe("plans", () => {
  it("checks a whole plan before anything runs", () => {
    const v = checkPlan(
      JSON.stringify([
        { kind: "pc.task", goal: "download the circular", where: "browser" },
        { kind: "pc.get_newest_file", query: "circular", since: "plan_start" },
        {
          kind: "phone.tool",
          tool: "send_message",
          args: { to: "Class", app: "whatsapp", file: { from_step: 2 } },
        },
      ]),
      FACTS,
    );
    expect(v.ok).toBe(true);
    expect(v.steps.map((s) => s.kind)).toEqual(["pc.task", "pc.get_newest_file", "phone.tool"]);
    expect(v.steps[1].makes_file).toBe(true);
    expect(v.outline).toHaveLength(3);
  });

  it("refuses a plan that is too long, uses a path, or needs a device it can't use", () => {
    const open = { kind: "pc.open", url: "https://a.example" };
    expect(checkPlan(JSON.stringify(Array(7).fill(open)), FACTS).reason).toMatch(/at most 6/);
    expect(
      checkPlan(JSON.stringify([{ kind: "pc.send_file", file: "C:\\x.pdf" }]), FACTS).reason,
    ).toMatch(/never a path/);
    expect(checkPlan(JSON.stringify([open]), { ...FACTS, linkOn: false }).reason).toMatch(
      /work together/i,
    );
    expect(
      checkPlan(JSON.stringify([{ kind: "phone.tool", tool: "device_plan" }]), FACTS).reason,
    ).toMatch(/can't be a phone\.tool/);
  });

  it("reports which steps ran", () => {
    const r = planReport(
      ["1. a", "2. b"],
      [
        { step: 1, ok: true, summary: "Done." },
        { step: 2, ok: false, summary: "Declined." },
      ],
    );
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/^The plan stopped at step 2/);
  });

  it("reads the PC's recent files by id, never by path", () => {
    const text =
      "<<<PC_DATA\ncircular.pdf · PDF · 118 KB · Downloads · 2026-12-17T10:02:00Z · [file:art_golden_1]\nx · [file:../x]\nPC_DATA>>>";
    expect(recentFiles(text)).toEqual([
      { name: "circular.pdf", modified: "2026-12-17T10:02:00Z", artifactId: "art_golden_1" },
    ]);
  });

  it("reads a from_step reference", () => {
    expect(fromStep({ from_step: 2 })).toBe(2);
    expect(fromStep({ from_step: 0 })).toBeNull();
    expect(fromStep("this")).toBeNull();
  });
});
