/**
 * The PC's read-only tools, phone half (MASTERPLAN idea 12, first step). The phone
 * borrows the paired PC's reach one tool at a time: it asks the PC for a signed listing of
 * its read-only connector tools (`tools.list` → `tools.listing`), and runs one with
 * `tools.call` → `tools.result`. Contract: `contracts/pc-tools-v1`, `docs/PC-TOOLS.md`.
 *
 * Effects only. Every decision is the Rust core's (`core/src/remote/pc_tools.rs`, through
 * the typed wrappers below): is a listing well formed and bound to the pinned PC, which
 * tools may be used, do the arguments fit, is the cache fresh, and what a result becomes
 * (capped, fenced, labelled untrusted). Here: the link, the clock, storage, the SHA-256
 * digest and the native signature check (`RemotePC.verifyHostSigned`).
 *
 * Off until the user turns it on (Devices ▸ Your PC). The model reaches it
 * through one tool, `pc_tool` (tools/definitions/remote.ts, handlers/pc.ts), never
 * directly. A failed, refused or timed-out call is reported as failed, never as an empty
 * success (CLAUDE.md rule 3).
 */

import type { ToolResult } from "../types";
import { coreCall } from "../core";
import { readJson, writeJson, type KV } from "../memory/store";
import { newId, payloadDigest } from "./pc/envelope";

export const PC_TOOLS_CONTRACT = "1.0.0";
/** The switch, and the last listing that verified (with the request it answered). */
export const PC_TOOLS_ON_KEY = "jarvis.android.pctools.on.v1";
export const PC_TOOLS_CACHE_KEY = "jarvis.android.pctools.v1";
/** How long the PC gets to answer `tools.list`. */
export const LIST_TIMEOUT_MS = 10_000;
/** The `timeout_ms` a call asks the PC to keep to, and the extra the phone waits on top. */
export const CALL_TIMEOUT_MS = 20_000;
export const CALL_GRACE_MS = 5_000;

/** One tool as the PC listed it (the contract's `tool`). */
export interface PcTool {
  name: string;
  connector: string;
  connector_label: string;
  description: string;
  read_only: true;
  version: number;
  input_schema: Record<string, unknown>;
}

export interface PcToolRefused {
  name: string;
  reason: string;
}

/** What the listing's signature covers besides its digest (the core names them). */
export interface PcSignedFields {
  connectionNonce: string;
  counter: number;
  messageType: string;
  taskId: string;
  signature: string;
}

/** What the PC link gives this client: RemotePC through usePcLink, a fake PC in tests. */
export interface PcToolsLink {
  /** The link is open and authorized now. */
  online(): boolean;
  /** The host id pinned at pairing. */
  hostId(): string;
  /** A signed write, true once it reached the socket (RemotePC.signalConfirmed). */
  send(type: string, data: Record<string, unknown>): Promise<boolean>;
  /** The native check of a detached host signature (RemotePC.verifyHostSigned). */
  verify(input: PcSignedFields & { payloadDigest: string }): Promise<boolean>;
}

/** No PC link: nothing is online, nothing can be sent or verified. */
const NO_LINK: PcToolsLink = {
  online: () => false,
  hostId: () => "",
  send: async () => false,
  verify: async () => false,
};

// ── The core's decisions (core/src/remote/pc_tools.rs) ─────────────────────────────

export interface ListingVerdict {
  ok: boolean;
  reason?: string;
  summary: string;
  listingId: string;
  revision: number;
  issuedAtMs: number;
  tools: PcTool[];
  refused: PcToolRefused[];
  signed?: PcSignedFields & { hostId: string };
}

/** Is this `tools.listing` payload shaped right, for this request, from the pinned PC? */
export function checkListing(
  data: unknown,
  expect: { hostId: string; requestId: string; nowMs: number },
): ListingVerdict {
  return coreCall("remote.check_listing", data ?? null, expect);
}

/** Is a cached listing still good to use (6 hours on the phone's clock)? */
export function listingFresh(
  fetchedAtMs: number,
  issuedAtMs: number,
  nowMs: number,
): { fresh: boolean; reason: string } {
  return coreCall("remote.listing_fresh", fetchedAtMs, issuedAtMs, nowMs);
}

/** The model's arguments (a JSON object as text) against the tool's advertised schema. */
export function checkCall(
  tool: PcTool,
  argsText: string,
): { ok: boolean; reason?: string; arguments?: Record<string, unknown> } {
  return coreCall("remote.check_call", tool, argsText);
}

/** A `tools.result` as the model sees it: fenced and capped, or a failure. */
export function readResult(
  data: unknown,
  expect: {
    callId: string;
    idempotencyKey: string;
    tool: string;
    connector: string;
    connectorLabel: string;
  },
): ToolResult {
  return coreCall("remote.read_result", data ?? null, expect);
}

/** The tools by name and argument names, for `pc_tool`'s description. */
export function toolsBrief(tools: readonly PcTool[]): string {
  return coreCall("remote.tools_brief", tools);
}

/** `pc_tool` `list` for the user: how many tools and their names (the result's summary). */
export function toolsSummary(tools: readonly PcTool[]): string {
  return coreCall("remote.tools_summary", tools);
}

/** `pc_tool` `list` for the model (the result's note): every tool's description and
 *  arguments, fenced as the PC's words. */
export function toolsNote(tools: readonly PcTool[], listingId: string, revision: number): string {
  return coreCall("remote.tools_note", tools, listingId, revision);
}

// ── The client ──────────────────────────────────────────────────────────────────────

export type PcToolsStatus = "off" | "waiting" | "fetching" | "ready" | "failed";

/** What Settings shows. A new object on every change (useSyncExternalStore). */
export interface PcToolsSnapshot {
  on: boolean;
  status: PcToolsStatus;
  tools: readonly PcTool[];
  refused: readonly PcToolRefused[];
  /** When the listing in use arrived (phone clock), 0 for none. */
  fetchedAt: number;
  /** One sentence: the listing's summary, or why there is none. */
  summary: string;
}

interface Cached {
  hostId: string;
  requestId: string;
  fetchedAt: number;
  data: unknown;
}

interface Verified {
  hostId: string;
  listingId: string;
  revision: number;
  issuedAt: number;
  fetchedAt: number;
  tools: PcTool[];
  refused: PcToolRefused[];
}

type Reply =
  { kind: "reply"; data: unknown } | { kind: "timeout" } | { kind: "link_lost" } | { kind: "off" };

interface Waiter {
  resolve(reply: Reply): void;
}

const OFF: ToolResult = {
  ok: false,
  error: "capability_unavailable",
  summary:
    "Using your PC's read-only tools is off. The user can turn it on in Devices ▸ Your PC ▸ Let me look things up on it.",
};

export class PcToolsClient {
  private readonly listeners = new Set<() => void>();
  private snap: PcToolsSnapshot;
  private verified: Verified | null = null;
  private listWaiter: (Waiter & { requestId: string }) | null = null;
  private refreshing: Promise<boolean> | null = null;
  private readonly calls = new Map<string, Waiter>();
  private readonly now: () => number;
  private link: PcToolsLink;

  constructor(
    link: PcToolsLink | null,
    private readonly store: KV,
    private readonly opts: {
      now?: () => number;
      listTimeoutMs?: number;
      callTimeoutMs?: number;
      callGraceMs?: number;
    } = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.link = link ?? NO_LINK;
    const on = readJson<unknown>(store, PC_TOOLS_ON_KEY, false) === true;
    this.snap = {
      on,
      status: on ? "waiting" : "off",
      tools: [],
      refused: [],
      fetchedAt: 0,
      summary: "",
    };
  }

  // ── What Settings reads ──

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): PcToolsSnapshot => this.snap;

  get on(): boolean {
    return this.snap.on;
  }

  private publish(patch: Partial<PcToolsSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* a UI observer must never break the client */
      }
    }
  }

  private fail(summary: string): false {
    this.publish({ status: "failed", summary });
    return false;
  }

  /** The switch. Off forgets the listing and fails whatever is waiting on the PC. */
  async setOn(on: boolean): Promise<void> {
    writeJson(this.store, PC_TOOLS_ON_KEY, on);
    if (!on) {
      this.verified = null;
      this.store.remove(PC_TOOLS_CACHE_KEY);
      this.settleAll({ kind: "off" });
      this.publish({ on: false, status: "off", tools: [], refused: [], fetchedAt: 0, summary: "" });
      return;
    }
    this.publish({ on: true, status: "waiting", summary: "" });
    if (this.link.online()) await this.refresh();
  }

  /** The PC was unpaired: the switch goes off with the listing. */
  forget(): void {
    void this.setOn(false);
  }

  // ── The link ──

  /** The link came up: use a fresh verified listing, or the cached one, or ask again. */
  async linkUp(): Promise<void> {
    if (!this.on) return;
    if (this.verified && this.fresh(this.verified)) return;
    if (!this.verified && (await this.restore())) return;
    await this.refresh();
  }

  /** The live RemotePC changed (paired, re-paired, closed): what was in flight on the
   *  old one can't be answered. */
  setLink(link: PcToolsLink | null): void {
    this.linkDown();
    this.link = link ?? NO_LINK;
  }

  /** The link went down: nothing in flight can be answered on it any more. */
  linkDown(): void {
    this.settleAll({ kind: "link_lost" });
    if (this.on && this.snap.status === "fetching") this.publish({ status: "waiting" });
  }

  private settleAll(reply: Reply): void {
    this.listWaiter?.resolve(reply);
    for (const waiter of [...this.calls.values()]) waiter.resolve(reply);
  }

  /** One event from the PC (already host-signed and verified by RemotePC). True when it
   *  was this client's: a listing or result for something this phone asked. */
  receive(ev: { event?: unknown; data?: unknown }): boolean {
    const data =
      ev.data && typeof ev.data === "object" ? (ev.data as Record<string, unknown>) : null;
    if (!data) return false;
    if (ev.event === "tools.listing") {
      const waiter = this.listWaiter;
      if (!waiter || data.request_id !== waiter.requestId) return false;
      waiter.resolve({ kind: "reply", data });
      return true;
    }
    if (ev.event === "tools.result") {
      const waiter = typeof data.call_id === "string" ? this.calls.get(data.call_id) : undefined;
      if (!waiter) return false;
      waiter.resolve({ kind: "reply", data });
      return true;
    }
    return false;
  }

  // ── The listing ──

  private fresh(v: Verified): boolean {
    return listingFresh(v.fetchedAt, v.issuedAt, this.now()).fresh;
  }

  /** The tools the palette may offer: a listing verified this session, for the pinned PC,
   *  with the switch on. A stale one is still offered; a call fetches it again first. */
  available(): readonly PcTool[] {
    const v = this.verified;
    return this.on && v && v.hostId === this.link.hostId() ? v.tools : [];
  }

  /** The last listing that verified, re-checked as it was decided on arrival and
   *  re-verified against the pinned key: storage is never trusted on its own. */
  private async restore(): Promise<boolean> {
    const cached = readJson<Cached | null>(this.store, PC_TOOLS_CACHE_KEY, null);
    const hostId = this.link.hostId();
    if (!cached || typeof cached !== "object") return false;
    if (cached.hostId !== hostId || !Number.isFinite(cached.fetchedAt)) {
      this.store.remove(PC_TOOLS_CACHE_KEY);
      return false;
    }
    const verdict = checkListing(cached.data, {
      hostId,
      requestId: String(cached.requestId ?? ""),
      nowMs: cached.fetchedAt,
    });
    if (!verdict.ok || !listingFresh(cached.fetchedAt, verdict.issuedAtMs, this.now()).fresh)
      return false;
    return this.adopt(cached.data, verdict, hostId, String(cached.requestId), cached.fetchedAt);
  }

  /** Ask the PC for its listing now (one request at a time). */
  refresh(): Promise<boolean> {
    this.refreshing ??= this.fetchListing().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async fetchListing(): Promise<boolean> {
    if (!this.on) return false;
    const hostId = this.link.hostId();
    if (!hostId || !this.link.online()) {
      this.publish({ status: "waiting", summary: "Waiting for your PC to connect." });
      return false;
    }
    this.publish({ status: "fetching", summary: "" });
    const requestId = newId("toolslist");
    const reply = new Promise<Reply>((resolve) => {
      const timer = setTimeout(
        () => waiter.resolve({ kind: "timeout" }),
        this.opts.listTimeoutMs ?? LIST_TIMEOUT_MS,
      );
      const waiter = {
        requestId,
        resolve: (r: Reply) => {
          clearTimeout(timer);
          if (this.listWaiter === waiter) this.listWaiter = null;
          resolve(r);
        },
      };
      this.listWaiter = waiter;
    });
    const sent = await this.link.send("tools.list", {
      contract_version: PC_TOOLS_CONTRACT,
      request_id: requestId,
    });
    if (!sent) this.listWaiter?.resolve({ kind: "link_lost" });
    const answer = await reply;
    if (answer.kind === "off") return false;
    if (answer.kind === "link_lost") {
      this.publish({
        status: "waiting",
        summary: "The link to your PC dropped. Trying again when it's back.",
      });
      return false;
    }
    if (answer.kind === "timeout")
      return this.fail(
        "Your PC didn't answer with its tools. It needs a JARVIS for Windows that speaks the pc-tools contract 1.0.0.",
      );
    const fetchedAt = this.now();
    const verdict = checkListing(answer.data, { hostId, requestId, nowMs: fetchedAt });
    if (!verdict.ok) return this.fail(verdict.summary);
    return this.adopt(answer.data, verdict, hostId, requestId, fetchedAt);
  }

  /** Check the listing's signature natively, then keep it. */
  private async adopt(
    data: unknown,
    verdict: ListingVerdict,
    hostId: string,
    requestId: string,
    fetchedAt: number,
  ): Promise<boolean> {
    const listing = (data as { listing: Record<string, unknown> }).listing;
    const unsigned = Object.fromEntries(Object.entries(listing).filter(([k]) => k !== "signature"));
    let good = false;
    if (verdict.signed) {
      // The native check uses the host id pinned at pairing, not the core's copy of it.
      const { connectionNonce, counter, messageType, taskId, signature } = verdict.signed;
      try {
        const digest = await payloadDigest(unsigned);
        good = await this.link.verify({
          connectionNonce,
          counter,
          messageType,
          taskId,
          signature,
          payloadDigest: digest,
        });
      } catch {
        good = false;
      }
    }
    if (!good) {
      this.verified = null;
      this.store.remove(PC_TOOLS_CACHE_KEY);
      return this.fail(
        "Your PC's tool list didn't verify against the key this phone paired with, so none of it is used.",
      );
    }
    // Switched off, or paired with another PC, while the check ran.
    if (!this.on || this.link.hostId() !== hostId) return false;
    this.verified = {
      hostId,
      listingId: verdict.listingId,
      revision: verdict.revision,
      issuedAt: verdict.issuedAtMs,
      fetchedAt,
      tools: verdict.tools,
      refused: verdict.refused,
    };
    writeJson(this.store, PC_TOOLS_CACHE_KEY, {
      hostId,
      requestId,
      fetchedAt,
      data,
    } satisfies Cached);
    this.publish({
      status: "ready",
      tools: verdict.tools,
      refused: verdict.refused,
      fetchedAt,
      summary: verdict.summary,
    });
    return true;
  }

  /** A verified listing that is fresh, fetching it again when it isn't; or why not. */
  private async ready(): Promise<Verified | ToolResult> {
    if (!this.on) return OFF;
    const current = this.verified;
    if (current && current.hostId === this.link.hostId() && this.fresh(current)) return current;
    if (!(await this.refresh()) || !this.verified)
      return {
        ok: false,
        error: "pc_tools_unavailable",
        summary:
          `I couldn't get your PC's current list of read-only tools. ${this.snap.summary}`.trim(),
      };
    return this.verified;
  }

  // ── What the model calls (through pc_tool and the dispatcher only) ──

  /** `pc_tool` `list`: the tools, their descriptions and arguments, fenced. */
  async list(): Promise<ToolResult> {
    const v = await this.ready();
    if ("ok" in v) return v;
    return {
      ok: true,
      summary: toolsSummary(v.tools),
      note: toolsNote(v.tools, v.listingId, v.revision),
    };
  }

  /** `pc_tool` `call`: one read-only tool, with its arguments as a JSON object in text. */
  async call(name: string, argsText: string, retried = false): Promise<ToolResult> {
    const v = await this.ready();
    if ("ok" in v) return v;
    const tool = v.tools.find((t) => t.name === name);
    if (!tool) {
      const names = v.tools.map((t) => t.name).join(", ") || "none";
      return {
        ok: false,
        error: "unknown_tool",
        summary: `Your PC has no read-only tool called "${name.slice(0, 60)}". It has: ${names}.`,
      };
    }
    const check = checkCall(tool, argsText);
    if (!check.ok || !check.arguments)
      return {
        ok: false,
        error: "bad_arguments",
        summary: `Nothing was sent to your PC: ${check.reason ?? "the arguments don't fit"}.`,
      };
    if (!this.link.online())
      return {
        ok: false,
        error: "unreachable",
        summary: `Your PC isn't connected right now, so I couldn't use its ${tool.connector_label}.`,
      };
    const result = await this.send(tool, check.arguments, v);
    if (result.error === "stale_listing" && !retried) {
      // A read is safe to ask again: once, against the PC's new listing.
      this.verified = null;
      return this.call(name, argsText, true);
    }
    return result;
  }

  private async send(
    tool: PcTool,
    args: Record<string, unknown>,
    v: Verified,
  ): Promise<ToolResult> {
    const callId = newId("pccall");
    const idempotencyKey = newId("idem");
    const timeoutMs = this.opts.callTimeoutMs ?? CALL_TIMEOUT_MS;
    const reply = new Promise<Reply>((resolve) => {
      const timer = setTimeout(
        () => waiter.resolve({ kind: "timeout" }),
        timeoutMs + (this.opts.callGraceMs ?? CALL_GRACE_MS),
      );
      const waiter: Waiter = {
        resolve: (r) => {
          clearTimeout(timer);
          this.calls.delete(callId);
          resolve(r);
        },
      };
      this.calls.set(callId, waiter);
    });
    const sent = await this.link.send("tools.call", {
      contract_version: PC_TOOLS_CONTRACT,
      call_id: callId,
      idempotency_key: idempotencyKey,
      listing_id: v.listingId,
      revision: v.revision,
      tool: tool.name,
      tool_version: tool.version,
      arguments: args,
      timeout_ms: timeoutMs,
    });
    if (!sent) {
      this.calls.get(callId)?.resolve({ kind: "link_lost" });
      await reply;
      return {
        ok: false,
        error: "unreachable",
        summary: `I couldn't send ${tool.name} to your PC: the link dropped. Nothing was read.`,
      };
    }
    const answer = await reply;
    switch (answer.kind) {
      case "timeout":
        return {
          ok: false,
          error: "timeout",
          summary: `Your PC didn't answer ${tool.name} within ${Math.round(timeoutMs / 1000)} seconds, so I have nothing from its ${tool.connector_label}.`,
        };
      case "link_lost":
        return {
          ok: false,
          error: "link_lost",
          summary: `The link to your PC dropped before ${tool.name} answered, so I have nothing from its ${tool.connector_label}.`,
        };
      case "off":
        return OFF;
      case "reply":
        return readResult(answer.data, {
          callId,
          idempotencyKey,
          tool: tool.name,
          connector: tool.connector,
          connectorLabel: tool.connector_label,
        });
    }
  }
}
