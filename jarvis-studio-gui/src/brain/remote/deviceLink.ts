/**
 * Phone and PC as one, phone half (MASTERPLAN idea 12, contract `contracts/devices-v1`,
 * `docs/DEVICES.md`): the nodes, hand-offs both ways, and files both ways over the paired
 * link that pairing already signs (RemotePC.signalConfirmed out, host-signed events in).
 *
 * Effects only. What a message may say, whether a file is taken, what a fetch may be
 * served, what the user is told: the Rust core (`core/src/remote/devices.rs` through
 * `./devices.ts`). Here: the link, timers, the bytes in memory, the SHA-256 of a file this
 * phone offers, and the native steps that save a received file (DeviceLink.kt).
 *
 * The switch ("Let my phone and PC work together", Settings ▸ Devices ▸ Your PC) is off
 * until the user turns it on. While off the phone advertises no hand-off or file
 * capability, refuses the PC's hand-offs and files (`not_accepted`), and acts on nothing;
 * `node.hello` and the status still go both ways. Acting from the phone is reached only
 * through the `devices` / `device_plan` tools, after the phone's yes (approveDeviceAct in
 * handlers/devices.ts): nothing here asks, and nothing here runs by itself except
 * answering the PC. A hand-off from the PC is only ever a notification the user taps.
 */

import type { ToolResult } from "../types";
import { readJson, writeJson, type KV } from "../memory/store";
import { deviceFile, deviceHandoff, type DeviceFileReply } from "../platform";
import { rememberReceived, type ReceivedFile } from "../chatFiles";
import { newId } from "./pc/envelope";
import {
  buildHandoff,
  buildOffer,
  CHUNK_BYTES,
  checkChunk,
  checkIncoming,
  DEVICES_CONTRACT,
  doneReply,
  handoffReply,
  incomingHandoff,
  MAX_FILE_BYTES,
  nodeView,
  OFFER_TTL_MS,
  receiveManifest,
  serveFetch,
  type DeviceLine,
  type NodeView,
} from "./devices";

export const DEVICES_ON_KEY = "jarvis.android.devices.on.v1";
export const DEVICES_NODE_KEY = "jarvis.android.devices.node.v1";
/** How long the other side gets to answer (bundle.json / DEVICES.md: 10 s). */
export const REPLY_TIMEOUT_MS = 10_000;
/** While sending a file: how long the PC may go quiet between fetches before the phone
 *  stops waiting. */
export const TRANSFER_IDLE_MS = 30_000;
/** node.hello again this often while the link is up. */
export const HELLO_EVERY_MS = 60_000;

/** What the paired link gives this client: RemotePC through usePcLink, a fake in tests. */
export interface DeviceLinkTransport {
  online(): boolean;
  hostId(): string;
  /** A signed write, true once it reached the socket (RemotePC.signalConfirmed). */
  send(type: string, data: Record<string, unknown>): Promise<boolean>;
}

/** The native half (DeviceLink.kt through platform): null off-device. */
export interface DeviceNative {
  handoff(args: {
    handoffId: string;
    kind: string;
    title: string;
    url: string;
    text: string;
  }): Promise<{ ok: boolean; summary: string; code?: string } | null>;
  file(args: Parameters<typeof deviceFile>[0]): Promise<DeviceFileReply | null>;
}

const PLATFORM_NATIVE: DeviceNative = { handoff: deviceHandoff, file: deviceFile };

const NO_LINK: DeviceLinkTransport = {
  online: () => false,
  hostId: () => "",
  send: async () => false,
};

export interface DeviceLinkSnapshot {
  on: boolean;
  /** The PC as it last said, in words; null until it has. */
  pc: NodeView | null;
  /** A file arriving or leaving right now, in words. */
  busy: string;
}

export const LINK_OFF: ToolResult = {
  ok: false,
  error: "capability_unavailable",
  summary:
    "“Let my phone and PC work together” is off, so nothing was sent. The user can turn it on in Settings ▸ Devices ▸ Your PC.",
};

const UNREACHABLE: ToolResult = {
  ok: false,
  error: "unreachable",
  summary: "Your PC isn't connected right now, so nothing was sent.",
};

const NEEDS_UPDATE = (what: string): ToolResult => ({
  ok: false,
  error: "timeout",
  summary: `Your PC didn't answer ${what} within 10 seconds. It needs a JARVIS for Windows that speaks devices-v1 ${DEVICES_CONTRACT}.`,
});

type Data = Record<string, unknown>;
type Answer =
  { kind: "reply"; event: string; data: Data } | { kind: "timeout" | "link_lost" | "off" };

interface Waiter {
  keys: string[];
  resolve(a: Answer): void;
  /** Start the clock again (a transfer that is still moving). */
  touch(ms: number): void;
}

interface Offered {
  artifactId: string;
  filename: string;
  bytes: Uint8Array;
  expiresAtMs: number;
  /** Called on each fetch served, so the sender's wait doesn't run out mid-transfer. */
  onFetch?: () => void;
}

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step)
    out += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(out);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class DeviceLinkClient {
  private readonly listeners = new Set<() => void>();
  private snap: DeviceLinkSnapshot;
  private link: DeviceLinkTransport;
  private readonly now: () => number;
  private readonly waiters = new Set<Waiter>();
  private readonly offered = new Map<string, Offered>();
  private node: { data: Data; seenAt: number } | null = null;
  private hello: ReturnType<typeof setInterval> | null = null;

  constructor(
    link: DeviceLinkTransport | null,
    private readonly store: KV,
    private readonly opts: {
      now?: () => number;
      native?: DeviceNative;
      replyTimeoutMs?: number;
      idleMs?: number;
      /** 0: no repeating node.hello (tests). */
      helloEveryMs?: number;
      /** Is the user using the phone right now (the app in front)? */
      present?: () => boolean;
    } = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.link = link ?? NO_LINK;
    this.snap = {
      on: readJson<unknown>(store, DEVICES_ON_KEY, false) === true,
      pc: null,
      busy: "",
    };
  }

  private get native(): DeviceNative {
    return this.opts.native ?? PLATFORM_NATIVE;
  }

  // ── What Settings reads ──

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): DeviceLinkSnapshot => this.snap;

  get on(): boolean {
    return this.snap.on;
  }

  private publish(patch: Partial<DeviceLinkSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* a UI observer must never break the client */
      }
    }
  }

  /** The switch. Off drops every file this phone offered and fails what waits on the PC;
   *  either way the PC hears the new capabilities. */
  async setOn(on: boolean): Promise<void> {
    writeJson(this.store, DEVICES_ON_KEY, on);
    if (!on) {
      this.offered.clear();
      this.settleAll({ kind: "off" });
    }
    this.publish({ on, busy: on ? this.snap.busy : "" });
    if (this.link.online()) await this.sayHello();
  }

  /** The PC was unpaired: the switch goes off, and what it said is forgotten. No hello
   *  goes out: the PC it would reach is no longer this phone's. */
  forget(): void {
    this.node = null;
    writeJson(this.store, DEVICES_ON_KEY, false);
    this.offered.clear();
    this.settleAll({ kind: "off" });
    this.publish({ on: false, pc: null, busy: "" });
  }

  // ── The link ──

  setLink(link: DeviceLinkTransport | null): void {
    this.linkDown();
    this.link = link ?? NO_LINK;
  }

  /** The link came up: say hello now, and every minute while it stays up. */
  async linkUp(): Promise<void> {
    const every = this.opts.helloEveryMs ?? HELLO_EVERY_MS;
    if (every > 0 && !this.hello) {
      this.hello = setInterval(() => {
        if (this.link.online()) void this.sayHello();
      }, every);
    }
    await this.sayHello();
  }

  /** The link went down: nothing in flight can be answered on it any more. */
  linkDown(): void {
    if (this.hello) clearInterval(this.hello);
    this.hello = null;
    this.settleAll({ kind: "link_lost" });
    this.publishNode();
  }

  private settleAll(answer: Answer): void {
    for (const w of [...this.waiters]) w.resolve(answer);
  }

  /** This phone as a node, advertising only what it will do now. */
  private selfNode(): Data {
    let id = readJson<string>(this.store, DEVICES_NODE_KEY, "");
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      id = newId("phone");
      writeJson(this.store, DEVICES_NODE_KEY, id);
    }
    const acts = this.on ? ["handoff.url", "handoff.text", "files.receive", "files.send"] : [];
    return {
      node_id: id,
      kind: "phone",
      name: "JARVIS phone",
      capabilities: [...acts, "presence"],
      presence: {
        state: this.opts.present?.() ? "active" : "unknown",
        idle_s: null,
        since_ms: null,
      },
      issued_at_ms: Math.floor(this.now()),
    };
  }

  /** node.hello; resolves with the PC's node.status, or null when it doesn't answer. */
  async sayHello(waitMs?: number): Promise<Data | null> {
    if (!this.link.online()) return null;
    const requestId = newId("hello");
    const reply = this.wait([`status:${requestId}`], waitMs ?? this.timeout);
    const sent = await this.link.send("node.hello", {
      contract_version: DEVICES_CONTRACT,
      request_id: requestId,
      node: this.selfNode(),
    });
    if (!sent) this.resolveKey(`status:${requestId}`, { kind: "link_lost" });
    const answer = await reply;
    return answer.kind === "reply" ? answer.data : null;
  }

  private get timeout(): number {
    return this.opts.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
  }

  private wait(keys: string[], ms: number): Promise<Answer> {
    return new Promise<Answer>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: Waiter = {
        keys,
        resolve: (a) => {
          clearTimeout(timer);
          if (!this.waiters.delete(waiter)) return;
          resolve(a);
        },
        touch: (next) => {
          clearTimeout(timer);
          timer = setTimeout(() => waiter.resolve({ kind: "timeout" }), next);
        },
      };
      this.waiters.add(waiter);
      waiter.touch(ms);
    });
  }

  private resolveKey(key: string, answer: Answer): boolean {
    for (const w of this.waiters) {
      if (w.keys.includes(key)) {
        w.resolve(answer);
        return true;
      }
    }
    return false;
  }

  private touchKey(key: string, ms: number): void {
    for (const w of this.waiters) if (w.keys.includes(key)) w.touch(ms);
  }

  private publishNode(): void {
    const n = this.node;
    this.publish({
      pc: n ? nodeView(n.data, n.seenAt, this.now(), this.link.online()) : null,
    });
  }

  // ── From the PC ──

  /** One event from the PC (already host-signed and checked by RemotePC). True when it
   *  was a devices-v1 message: this client's, handled or dropped, never anyone else's. */
  receive(ev: { event?: unknown; data?: unknown }): boolean {
    const event = typeof ev.event === "string" ? ev.event : "";
    const verdict = checkIncoming(event, ev.data);
    if (!verdict.schema) return false;
    const data = (ev.data && typeof ev.data === "object" ? ev.data : {}) as Data;
    if (event === "artifact.fetch") {
      void this.serve(data);
      return true;
    }
    if (!verdict.ok) return true; // A malformed devices-v1 message is dropped, never acted on.
    switch (event) {
      case "node.status": {
        const node = data.node as Data;
        if (node?.kind === "pc") {
          this.node = { data: node, seenAt: this.now() };
          this.publishNode();
        }
        if (data.request_id)
          this.resolveKey(`status:${String(data.request_id)}`, { kind: "reply", event, data });
        return true;
      }
      case "handoff.offer":
        void this.handoffIn(data);
        return true;
      case "handoff.result":
        this.resolveKey(`handoff:${String(data.handoff_id)}`, { kind: "reply", event, data });
        return true;
      case "artifact.offer": {
        const requestId = String(data.request_id ?? "");
        if (requestId && this.resolveKey(`pull:${requestId}`, { kind: "reply", event, data }))
          return true;
        void this.offerIn(data);
        return true;
      }
      case "artifact.chunk":
        this.resolveKey(`chunk:${String(data.artifact_id)}`, { kind: "reply", event, data });
        return true;
      case "artifact.done":
        this.resolveKey(`done:${String(data.artifact_id)}`, { kind: "reply", event, data });
        return true;
      default:
        return true;
    }
  }

  /** A link or text from the PC: a notification to tap while the switch is on; refused
   *  (`not_accepted`) while it's off. Never opened here. */
  private async handoffIn(offer: Data): Promise<void> {
    const notice = incomingHandoff(offer, this.on);
    if (!notice.handoff_id) return;
    let status = "shown";
    let error: { code: string; message: string } | undefined;
    if (!notice.accept) {
      status = "refused";
      error = {
        code: notice.code ?? "refused",
        message:
          notice.code === "not_accepted"
            ? "This phone is set not to take hand-offs from the PC."
            : "This phone didn't take that hand-off.",
      };
    } else {
      const shown = await this.native
        .handoff({
          handoffId: notice.handoff_id,
          kind: notice.kind,
          title: notice.title,
          url: notice.url ?? "",
          text: notice.text ?? "",
        })
        .catch(() => null);
      if (!shown?.ok) {
        status = "failed";
        error = {
          code: "failed",
          message: (shown?.summary || "The phone couldn't show it.").slice(0, 300),
        };
      }
    }
    await this.link.send("handoff.result", {
      contract_version: DEVICES_CONTRACT,
      handoff_id: notice.handoff_id,
      status,
      ...(error ? { error } : {}),
      completed_at_ms: Math.floor(this.now()),
    });
  }

  /** A file the PC offered on its own: taken with no prompt while the switch is on (a
   *  notification says it arrived), refused while it's off. */
  private async offerIn(offer: Data): Promise<void> {
    const manifest = (offer.manifest ?? {}) as Data;
    const artifactId = String(manifest.artifact_id ?? "");
    if (!this.on) {
      await this.sendDone(artifactId, "refused", {
        code: "not_accepted",
        message: "This phone is set not to take files from the PC.",
      });
      return;
    }
    await this.receiveFile(offer);
  }

  private async sendDone(
    artifactId: string,
    status: "saved" | "refused" | "failed",
    error?: { code: string; message: string },
    savedAs?: string,
  ): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(artifactId)) return;
    await this.link.send("artifact.done", {
      contract_version: DEVICES_CONTRACT,
      artifact_id: artifactId,
      status,
      ...(savedAs ? { saved_as: savedAs.slice(0, 200) } : {}),
      ...(error ? { error: { code: error.code, message: error.message.slice(0, 300) } } : {}),
    });
  }

  /** Fetch an offered file chunk by chunk into native's temp file, then have native check
   *  its SHA-256 and save it; the PC hears how it ended (artifact.done). */
  private async receiveFile(offer: Data): Promise<ToolResult & { file?: ReceivedFile }> {
    const accept = receiveManifest(offer, this.now());
    const manifest = (offer.manifest ?? {}) as Data;
    const artifactId = String(manifest.artifact_id ?? "");
    if (!accept.ok) {
      await this.sendDone(artifactId, "refused", {
        code: accept.code ?? "refused",
        message: accept.message,
      });
      return {
        ok: false,
        error: accept.code ?? "refused",
        summary: `I didn't take it: ${accept.message}`,
      };
    }
    const name = accept.filename;
    const size = accept.size;
    const sha256 = String(manifest.sha256 ?? "");
    const transferId = newId("recv");
    const step = (op: "begin" | "append" | "finish" | "abort", offset = 0, data = "") =>
      this.native
        .file({
          op,
          transferId,
          offset,
          data,
          filename: name,
          mediaType: accept.media_type,
          sha256,
          size,
        })
        .catch(() => null);
    const stop = async (code: string, message: string, refused = false) => {
      await step("abort");
      this.publish({ busy: "" });
      await this.sendDone(artifactId, refused ? "refused" : "failed", { code, message });
      return { ok: false, error: code, summary: message };
    };
    const begun = await step("begin");
    if (!begun)
      return stop("failed", "Files from your PC can only be saved in the JARVIS app on the phone.");
    if (!begun.ok)
      return stop(
        begun.code || "failed",
        begun.summary || "The phone couldn't start saving it.",
        ["blocked_type", "bad_request", "too_large"].includes(String(begun.code)),
      );
    this.publish({ busy: `Receiving ${name} from your PC` });
    let offset = 0;
    for (;;) {
      if (!this.link.online())
        return stop("offline", "The link to your PC dropped before all of it arrived.");
      if (!this.on)
        return stop("not_accepted", "“Let my phone and PC work together” was turned off.", true);
      const length = Math.max(1, Math.min(CHUNK_BYTES, size - offset));
      const reply = this.wait([`chunk:${artifactId}`], this.timeout);
      const sent = await this.link.send("artifact.fetch", {
        contract_version: DEVICES_CONTRACT,
        artifact_id: artifactId,
        offset,
        length,
      });
      if (!sent) this.resolveKey(`chunk:${artifactId}`, { kind: "link_lost" });
      const answer = await reply;
      if (answer.kind !== "reply")
        return stop(
          answer.kind === "timeout" ? "timeout" : "offline",
          answer.kind === "timeout"
            ? "Your PC stopped sending the file partway, so it wasn't kept."
            : "The link to your PC dropped before all of it arrived.",
        );
      const v = checkChunk(answer.data, { artifactId, offset, size });
      if (!v.ok) {
        const said = v.message ? ` ${v.message}` : "";
        return stop(v.code ?? "failed", `The file didn't arrive whole, so it wasn't kept.${said}`);
      }
      if (v.bytes > 0) {
        const wrote = await step("append", offset, String(answer.data.data ?? ""));
        if (!wrote?.ok)
          return stop(wrote?.code || "failed", wrote?.summary || "The phone couldn't write it.");
      }
      offset += v.bytes;
      if (v.last) break;
    }
    const done = await step("finish");
    this.publish({ busy: "" });
    if (!done?.ok) {
      const code = done?.code || "failed";
      await this.sendDone(artifactId, "failed", {
        code,
        message: done?.summary || "The phone couldn't save it.",
      });
      return {
        ok: false,
        error: code,
        summary:
          code === "checksum_mismatch"
            ? `${name} arrived damaged (its checksum didn't match), so it wasn't kept.`
            : `I couldn't save ${name} on the phone. ${done?.summary ?? ""}`.trim(),
      };
    }
    const savedAs = done.savedAs || name;
    const file: ReceivedFile = {
      name: savedAs,
      outboxPath: done.outboxPath ?? "",
      bytes: done.bytes ?? size,
      mediaType: accept.media_type,
      at: this.now(),
    };
    rememberReceived(file, this.now());
    await this.sendDone(artifactId, "saved", undefined, savedAs);
    return {
      ok: true,
      summary: `Saved ${savedAs} from your PC in Download/JARVIS on this phone (${sizeLabel(file.bytes)}).`,
      data: { file: { name: savedAs, bytes: file.bytes, mediaType: file.mediaType } },
      file,
    };
  }

  /** The PC fetching a file this phone offered: only by the id it was offered under. */
  private async serve(fetch: Data): Promise<void> {
    const id = String(fetch.artifact_id ?? "");
    const reg = this.offered.get(id) ?? null;
    const s = serveFetch(
      fetch,
      reg
        ? { artifactId: reg.artifactId, size: reg.bytes.length, expiresAtMs: reg.expiresAtMs }
        : null,
      this.now(),
    );
    if (!s.artifact_id) return;
    if (!s.ok) {
      await this.link.send("artifact.chunk", {
        contract_version: DEVICES_CONTRACT,
        artifact_id: s.artifact_id,
        offset: s.offset,
        data: "",
        eof: true,
        error: { code: s.code ?? "failed", message: s.message ?? "" },
      });
      return;
    }
    reg?.onFetch?.();
    const slice = reg ? reg.bytes.subarray(s.offset, s.offset + s.length) : new Uint8Array();
    await this.link.send("artifact.chunk", {
      contract_version: DEVICES_CONTRACT,
      artifact_id: s.artifact_id,
      offset: s.offset,
      data: toBase64(slice),
      eof: s.eof,
    });
  }

  // ── What the phone starts (from handlers/devices.ts only, after the phone's yes) ──

  private ready(): ToolResult | null {
    if (!this.on) return LINK_OFF;
    if (!this.link.online()) return UNREACHABLE;
    return null;
  }

  /** handoff.offer → the PC's handoff.result, reported exactly as it said. */
  async handOff(input: {
    kind: "url" | "text";
    url?: string;
    text?: string;
    title?: string;
  }): Promise<ToolResult> {
    const blocked = this.ready();
    if (blocked) return blocked;
    const handoffId = newId("hand");
    const built = buildHandoff({ handoffId, ...input, nowMs: this.now() });
    if (!built.ok || !built.message)
      return {
        ok: false,
        error: "bad_request",
        summary: `Nothing was sent: ${built.reason ?? "it couldn't be handed over"}.`,
      };
    const reply = this.wait([`handoff:${handoffId}`], this.timeout);
    const sent = await this.link.send("handoff.offer", built.message);
    if (!sent) this.resolveKey(`handoff:${handoffId}`, { kind: "link_lost" });
    const answer = await reply;
    if (answer.kind === "off") return LINK_OFF;
    if (answer.kind === "link_lost")
      return {
        ok: false,
        error: "offline",
        summary: "The link to your PC dropped, so I can't tell whether it opened it.",
      };
    if (answer.kind !== "reply") return NEEDS_UPDATE("the hand-off");
    return handoffReply(answer.data, input.kind);
  }

  /** artifact.offer for bytes this phone holds; serves the PC's fetches; reports its
   *  artifact.done exactly. */
  async sendFile(input: {
    name: string;
    bytes: Uint8Array;
    note?: string;
    taskId?: string;
  }): Promise<ToolResult> {
    const blocked = this.ready();
    if (blocked) return blocked;
    if (input.bytes.length > MAX_FILE_BYTES)
      return {
        ok: false,
        error: "too_large",
        summary: `${input.name} is over 50 MB, the most that moves between devices.`,
      };
    const artifactId = newId("art");
    const sha256 = await sha256Hex(input.bytes);
    const built = buildOffer({
      offerId: newId("offer"),
      purpose: "send",
      note: input.note ?? "",
      artifactId,
      filename: input.name,
      size: input.bytes.length,
      sha256,
      taskId: input.taskId ?? newId("send"),
      nowMs: this.now(),
    });
    if (!built.ok || !built.message)
      return {
        ok: false,
        error: "bad_request",
        summary: `Nothing was sent: ${built.reason ?? "it couldn't be offered"}.`,
      };
    const filename = String((built.message.manifest as Data).filename);
    const key = `done:${artifactId}`;
    let fetched = false;
    this.offered.set(artifactId, {
      artifactId,
      filename,
      bytes: input.bytes,
      expiresAtMs: this.now() + OFFER_TTL_MS,
      onFetch: () => {
        fetched = true;
        this.touchKey(key, this.opts.idleMs ?? TRANSFER_IDLE_MS);
      },
    });
    this.publish({ busy: `Sending ${filename} to your PC` });
    try {
      const reply = this.wait([key], this.timeout);
      const sent = await this.link.send("artifact.offer", built.message);
      if (!sent) this.resolveKey(key, { kind: "link_lost" });
      const answer = await reply;
      if (answer.kind === "off") return LINK_OFF;
      if (answer.kind === "link_lost")
        return {
          ok: false,
          error: "offline",
          summary: fetched
            ? `The link to your PC dropped while it was taking ${filename}, so I can't tell whether it saved it.`
            : "The link to your PC dropped, so nothing was sent.",
        };
      if (answer.kind !== "reply")
        return fetched
          ? {
              ok: false,
              error: "unconfirmed",
              summary: `Your PC stopped taking ${filename} partway and never said whether it saved it.`,
            }
          : NEEDS_UPDATE("the file offer");
      return doneReply(answer.data, filename);
    } finally {
      this.offered.delete(artifactId);
      this.publish({ busy: "" });
    }
  }

  /** artifact.pull for an id the PC listed in files.recent; the PC offers it (same
   *  request id) and the phone fetches and saves it. */
  async pull(artifactId: string): Promise<ToolResult & { file?: ReceivedFile }> {
    const blocked = this.ready();
    if (blocked) return blocked;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(artifactId))
      return {
        ok: false,
        error: "bad_request",
        summary:
          "That isn't one of the file ids your PC listed. Ask your PC for its recent files first.",
      };
    const requestId = newId("pull");
    const reply = this.wait([`pull:${requestId}`, `done:${artifactId}`], this.timeout);
    const sent = await this.link.send("artifact.pull", {
      contract_version: DEVICES_CONTRACT,
      request_id: requestId,
      artifact_id: artifactId,
    });
    if (!sent) this.resolveKey(`pull:${requestId}`, { kind: "link_lost" });
    const answer = await reply;
    if (answer.kind === "off") return LINK_OFF;
    if (answer.kind === "link_lost")
      return {
        ok: false,
        error: "offline",
        summary: "The link to your PC dropped, so nothing came over.",
      };
    if (answer.kind !== "reply") return NEEDS_UPDATE("the request for that file");
    if (answer.event === "artifact.done") return doneReply(answer.data, "that file");
    return this.receiveFile(answer.data);
  }

  // ── The status ──

  /** The PC's line in the `devices` `status` answer. Asks it once if it hasn't been heard
   *  from lately (read-only, no yes needed). */
  async pcLine(paired: boolean, waitMs = 4_000): Promise<DeviceLine> {
    if (!paired) return { kind: "pc", state: "not_paired" };
    if (!this.link.online())
      return { kind: "pc", state: "offline", detail: "offline (not connected)" };
    const stale = !this.node || this.now() - this.node.seenAt >= 60_000;
    if (stale) await this.sayHello(waitMs);
    this.publishNode();
    const view = this.snap.pc;
    if (!view)
      return {
        kind: "pc",
        state: "online",
        detail:
          "online, but it didn't say whether you're at it (its JARVIS for Windows may need an update for devices-v1)",
      };
    return {
      kind: "pc",
      name: view.name,
      state: view.online ? "online" : "offline",
      detail: view.words,
    };
  }
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${Math.max(bytes, 0)} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
