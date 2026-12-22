/**
 * The phone half of devices-v1 against a fake PC: every message the phone sends is
 * checked against the contract's JSON Schemas, and every answer is reported as the PC
 * gave it. The switch is off by default and, while off, nothing acts.
 */

import { afterEach, describe, expect, it } from "vitest";
import { memoryKV } from "./pcTools.fake";
import { DEVICE_GOLDEN, ISSUED, fakeDeviceNative, fakeDevicePc } from "./deviceLink.fake";
import type { FakeDevicePcOptions, PcFile } from "./deviceLink.fake";
import { DEVICES_ON_KEY, DeviceLinkClient, LINK_OFF, sha256Hex } from "./deviceLink";
import { forgetFiles, receivedFile } from "../chatFiles";

const NOW = ISSUED + 1_000;

async function setUp(
  opts: FakeDevicePcOptions & {
    on?: boolean;
    native?: Parameters<typeof fakeDeviceNative>[0];
  } = {},
) {
  const pc = fakeDevicePc(opts);
  const nat = fakeDeviceNative(opts.native);
  const kv = memoryKV();
  const client = pc.attach(
    new DeviceLinkClient(pc.link, kv, {
      now: () => NOW,
      native: nat.native,
      replyTimeoutMs: 40,
      idleMs: 40,
      helloEveryMs: 0,
      present: () => true,
    }),
  );
  if (opts.on) await client.setOn(true);
  pc.sent.length = 0;
  return { pc, nat, kv, client };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 10; i++) await tick();
}

function bytes(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 0xff;
  return out;
}

const golden = (schema: string, n = 0) =>
  structuredClone(DEVICE_GOLDEN.filter((g) => g.schema === schema && g.valid)[n].value);

afterEach(() => forgetFiles());

describe("the switch and the node", () => {
  it("is off by default and, while off, advertises only presence", async () => {
    const { client, pc } = await setUp();
    expect(client.on).toBe(false);
    const status = await client.sayHello();
    expect(status).toMatchObject({ node: { kind: "pc" } });
    const hello = pc.sent.find((m) => m.type === "node.hello")!;
    expect((hello.data.node as { capabilities: string[] }).capabilities).toEqual(["presence"]);
    expect(pc.invalid).toEqual([]);
  });

  it("remembers the switch, advertises hand-offs and files when on, and reads the PC", async () => {
    const { client, pc, kv } = await setUp();
    await client.setOn(true);
    expect(kv.map.get(DEVICES_ON_KEY)).toBe("true");
    const hello = pc.sent.find((m) => m.type === "node.hello")!;
    expect((hello.data.node as { capabilities: string[] }).capabilities).toEqual([
      "handoff.url",
      "handoff.text",
      "files.receive",
      "files.send",
      "presence",
    ]);
    expect((hello.data.node as { presence: { state: string } }).presence.state).toBe("active");
    expect(client.snapshot().pc).toMatchObject({
      kind: "pc",
      online: true,
      words: "online, you're at it",
    });
    expect(pc.invalid).toEqual([]);
  });

  it("keeps one node id across hellos", async () => {
    const { client, pc } = await setUp();
    await client.sayHello();
    await client.sayHello();
    const ids = pc.sent.map((m) => (m.data.node as { node_id: string }).node_id);
    expect(ids[0]).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(ids[1]).toBe(ids[0]);
  });

  it("forgets the PC and turns the switch off on unpair", async () => {
    const { client, pc, kv } = await setUp({ on: true });
    await client.sayHello();
    pc.sent.length = 0;
    client.forget();
    await settle();
    expect(client.snapshot()).toMatchObject({ on: false, pc: null });
    expect(kv.map.get(DEVICES_ON_KEY)).toBe("false");
    expect(pc.sent).toEqual([]);
  });

  it("drops a malformed devices-v1 message and leaves other events alone", async () => {
    const { client, pc } = await setUp();
    const bad = DEVICE_GOLDEN.find((g) => g.schema === "node_status" && !g.valid)!;
    expect(client.receive({ event: "node.status", data: bad.value })).toBe(true);
    expect(client.snapshot().pc).toBeNull();
    expect(client.receive({ event: "tools.listing", data: {} })).toBe(false);
    expect(client.receive({ event: "task.result", data: {} })).toBe(false);
    expect(pc.sent).toEqual([]);
  });
});

describe("the status line", () => {
  it("says not paired, offline, or what the PC said", async () => {
    const { client, pc } = await setUp();
    expect(await client.pcLine(false)).toEqual({ kind: "pc", state: "not_paired" });
    pc.state.online = false;
    expect(await client.pcLine(true)).toMatchObject({ state: "offline" });
    pc.state.online = true;
    expect(await client.pcLine(true)).toMatchObject({
      state: "online",
      name: "Anaay's laptop",
      detail: "online, you're at it",
    });
  });

  it("doesn't claim presence when the PC never answers", async () => {
    const { client } = await setUp({ status: "silent" });
    const line = await client.pcLine(true, 20);
    expect(line.state).toBe("online");
    expect(line.detail).toMatch(/didn't say whether you're at it/);
  });
});

describe("hand-offs from the phone", () => {
  it("refuses while the switch is off and sends nothing", async () => {
    const { client, pc } = await setUp();
    expect(await client.handOff({ kind: "url", url: "https://a.example/x" })).toEqual(LINK_OFF);
    expect(pc.sent).toEqual([]);
  });

  it("says the PC isn't connected when the link is down", async () => {
    const { client, pc } = await setUp({ on: true });
    pc.state.online = false;
    const r = await client.handOff({ kind: "url", url: "https://a.example/x" });
    expect(r).toMatchObject({ ok: false, error: "unreachable" });
  });

  it("reports exactly what the PC said: opened", async () => {
    const { client, pc } = await setUp({ on: true });
    const r = await client.handOff({
      kind: "url",
      url: "https://school.example/c.pdf",
      title: "C",
    });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/PC/);
    const offer = pc.sent.find((m) => m.type === "handoff.offer")!;
    expect(offer.data).toMatchObject({
      kind: "url",
      url: "https://school.example/c.pdf",
      from: "phone",
    });
    expect(pc.invalid).toEqual([]);
  });

  it("reports a refusal as a refusal", async () => {
    const { client } = await setUp({ on: true, handoff: "refused" });
    const r = await client.handOff({ kind: "text", text: "Chapter 4" });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/^Your PC refused it/);
    expect(r.summary).toMatch(/Nothing was opened/);
  });

  it("never claims success when the PC is silent", async () => {
    const { client } = await setUp({ on: true, handoff: "silent" });
    const r = await client.handOff({ kind: "url", url: "https://a.example/x" });
    expect(r).toMatchObject({ ok: false, error: "timeout" });
    expect(r.summary).toMatch(/didn't answer the hand-off within 10 seconds/);
  });

  it("won't hand over a link that isn't http(s)", async () => {
    const { client, pc } = await setUp({ on: true });
    const r = await client.handOff({ kind: "url", url: "javascript:alert(1)" });
    expect(r).toMatchObject({ ok: false, error: "bad_request" });
    expect(pc.sent).toEqual([]);
  });
});

describe("hand-offs from the PC", () => {
  it("is only a notification while the switch is on, and the PC hears it was shown", async () => {
    const { pc, nat } = await setUp({ on: true });
    pc.push("handoff.offer", golden("handoff_offer", 1));
    await settle();
    expect(nat.shown).toEqual([
      expect.objectContaining({
        handoffId: "hand-2",
        kind: "text",
        text: "Chapter 4: rotational motion",
      }),
    ]);
    expect(pc.sent).toEqual([
      {
        type: "handoff.result",
        data: expect.objectContaining({ handoff_id: "hand-2", status: "shown" }),
      },
    ]);
    expect(pc.invalid).toEqual([]);
  });

  it("is refused while the switch is off, with no notification", async () => {
    const { pc, nat } = await setUp();
    pc.push("handoff.offer", golden("handoff_offer", 1));
    await settle();
    expect(nat.shown).toEqual([]);
    expect(pc.sent[0].data).toMatchObject({
      status: "refused",
      error: { code: "not_accepted" },
    });
    expect(pc.invalid).toEqual([]);
  });

  it("refuses an offer that says it came from the phone", async () => {
    const { pc, nat } = await setUp({ on: true });
    pc.push("handoff.offer", golden("handoff_offer", 0));
    await settle();
    expect(nat.shown).toEqual([]);
    expect(pc.sent[0].data).toMatchObject({ status: "refused" });
  });

  it("tells the PC it failed when the phone couldn't show it", async () => {
    const { pc } = await setUp({ on: true, native: { handoff: "fail" } });
    pc.push("handoff.offer", golden("handoff_offer", 1));
    await settle();
    expect(pc.sent[0].data).toMatchObject({ status: "failed" });
    expect(pc.invalid).toEqual([]);
  });
});

describe("files to the PC", () => {
  it("offers under an opaque id, serves the PC's fetches, and reports its done", async () => {
    const { client, pc } = await setUp({ on: true });
    const data = bytes(600_000);
    const r = await client.sendFile({ name: "notes.pdf", bytes: data });
    expect(r.ok).toBe(true);
    const offer = pc.sent.find((m) => m.type === "artifact.offer")!;
    const manifest = offer.data.manifest as Record<string, unknown>;
    expect(manifest).toMatchObject({ filename: "notes.pdf", size: 600_000 });
    expect(manifest.sha256).toBe(await sha256Hex(data));
    expect(String(manifest.artifact_id)).not.toMatch(/[/\\]/);
    const id = String(manifest.artifact_id);
    // By hash: comparing 600,000 bytes one by one took seconds on a busy machine.
    expect(await sha256Hex(pc.received[id])).toBe(manifest.sha256);
    expect(pc.types().filter((t) => t === "artifact.chunk")).toHaveLength(3);
    expect(pc.invalid).toEqual([]);
  });

  it("stops serving once the send is over", async () => {
    const { client, pc } = await setUp({ on: true });
    await client.sendFile({ name: "a.txt", bytes: bytes(10) });
    const id = String(
      (pc.sent.find((m) => m.type === "artifact.offer")!.data.manifest as { artifact_id: string })
        .artifact_id,
    );
    pc.sent.length = 0;
    pc.push("artifact.fetch", {
      contract_version: "1.0.0",
      artifact_id: id,
      offset: 0,
      length: 10,
    });
    await settle();
    expect(pc.sent[0].data).toMatchObject({
      data: "",
      eof: true,
      error: { code: "unknown_artifact" },
    });
    expect(pc.invalid).toEqual([]);
  });

  it("serves nothing for an id it never offered", async () => {
    const { pc } = await setUp({ on: true });
    pc.push("artifact.fetch", golden("artifact_fetch"));
    await settle();
    expect(pc.sent[0].data).toMatchObject({ artifact_id: "art_golden_1", data: "", eof: true });
    expect((pc.sent[0].data.error as { code: string }).code).toBeTruthy();
  });

  it("reports the PC's refusal as a refusal", async () => {
    const { client } = await setUp({ on: true, takeFiles: "refuse" });
    const r = await client.sendFile({ name: "a.txt", bytes: bytes(10) });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/^Your PC didn't take a\.txt/);
  });

  it("never claims success when the PC is silent", async () => {
    const { client } = await setUp({ on: true, takeFiles: "silent" });
    const r = await client.sendFile({ name: "a.txt", bytes: bytes(10) });
    expect(r).toMatchObject({ ok: false, error: "timeout" });
  });

  it("refuses while the switch is off", async () => {
    const { client, pc } = await setUp();
    expect(await client.sendFile({ name: "a.txt", bytes: bytes(10) })).toEqual(LINK_OFF);
    expect(pc.sent).toEqual([]);
  });
});

describe("files from the PC", () => {
  const pdf: PcFile = { filename: "circular.pdf", bytes: bytes(300_000, 3) };

  it("pulls a listed file, checks it whole, saves it, and tells the PC", async () => {
    const { client, pc, nat } = await setUp({ on: true, files: { art_1: pdf } });
    const r = await client.pull("art_1");
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/Saved circular\.pdf from your PC in Download\/JARVIS/);
    expect(nat.saved.map((f) => f.name)).toEqual(["circular.pdf"]);
    expect(await sha256Hex(nat.saved[0].bytes)).toBe(await sha256Hex(pdf.bytes)); // by hash, as above
    expect(nat.ops).toEqual(["begin", "append", "append", "finish"]);
    expect(pc.sent.at(-1)).toEqual({
      type: "artifact.done",
      data: expect.objectContaining({ artifact_id: "art_1", status: "saved" }),
    });
    expect(receivedFile("circular", NOW)).toMatchObject({ outboxPath: "/outbox/circular.pdf" });
    expect(pc.invalid).toEqual([]);
  });

  it("keeps nothing when the checksum doesn't match, and says so", async () => {
    const { client, pc, nat } = await setUp({
      on: true,
      files: { art_1: { ...pdf, badSha: true } },
    });
    const r = await client.pull("art_1");
    expect(r).toMatchObject({ ok: false, error: "checksum_mismatch" });
    expect(nat.saved).toEqual([]);
    expect(pc.sent.at(-1)?.data).toMatchObject({
      status: "failed",
      error: { code: "checksum_mismatch" },
    });
    expect(pc.invalid).toEqual([]);
  });

  it("reports the PC's failure for a file it no longer lists", async () => {
    const { client } = await setUp({ on: true, files: {} });
    const r = await client.pull("art_gone");
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/isn't listed any more/);
  });

  it("takes only an id, never a path", async () => {
    const { client, pc } = await setUp({ on: true });
    const r = await client.pull("C:\\Users\\x\\secret.txt");
    expect(r).toMatchObject({ ok: false, error: "bad_request" });
    expect(pc.sent).toEqual([]);
  });

  it("takes a file the PC offers on its own while on, with a notification and no prompt", async () => {
    const { pc, nat } = await setUp({ on: true, files: { art_own: pdf } });
    const sha = await sha256Hex(pdf.bytes);
    pc.push("artifact.offer", {
      ...golden("artifact_offer"),
      manifest: {
        ...(golden("artifact_offer").manifest as object),
        artifact_id: "art_own",
        size: pdf.bytes.length,
        sha256: sha,
      },
    });
    for (let i = 0; i < 40 && nat.saved.length === 0; i++) await tick();
    await settle();
    expect(nat.saved.map((s) => s.name)).toEqual(["circular.pdf"]);
    expect(pc.sent.at(-1)?.data).toMatchObject({ artifact_id: "art_own", status: "saved" });
    expect(pc.invalid).toEqual([]);
  });

  it("refuses a file the PC offers while the switch is off", async () => {
    const { pc, nat } = await setUp();
    pc.push("artifact.offer", golden("artifact_offer"));
    await settle();
    expect(nat.ops).toEqual([]);
    expect(pc.sent).toEqual([
      {
        type: "artifact.done",
        data: expect.objectContaining({
          status: "refused",
          error: expect.objectContaining({ code: "not_accepted" }),
        }),
      },
    ]);
    expect(pc.invalid).toEqual([]);
  });

  it("refuses a blocked type before anything is written", async () => {
    const { pc, nat } = await setUp({ on: true });
    const apk = DEVICE_GOLDEN.find(
      (g) => g.schema === "artifact_offer" && /apk/.test(JSON.stringify(g.value)),
    )!;
    pc.push("artifact.offer", structuredClone(apk.value));
    await settle();
    expect(nat.ops).toEqual([]);
    expect(pc.sent[0].data).toMatchObject({ status: "refused", error: { code: "blocked_type" } });
    expect(pc.invalid).toEqual([]);
  });

  it("says files only save in the app on the phone", async () => {
    const { client } = await setUp({
      on: true,
      files: { art_1: pdf },
      native: { onDevice: false },
    });
    const r = await client.pull("art_1");
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/only be saved in the JARVIS app on the phone/);
  });
});
