/**
 * MCP on the phone (MASTERPLAN idea 12, "later, MCP on the phone"). The user's own MCP
 * servers, reached over Streamable HTTP, lend JARVIS their tools; the model reaches them
 * through one tool, `mcp_tool` (`list` / `call`: tools/definitions/remote.ts,
 * handlers/mcp.ts), never directly.
 *
 * Effects only. Every decision is the Rust core's (`core/src/remote/mcp.rs`, through the
 * typed wrappers below): may this address be used, what an HTTP answer says (JSON or an
 * event stream), which tools a server lends and which of them only read, do a call's
 * arguments fit, and what a result becomes (text only, capped, fenced, labelled
 * untrusted). Here: HTTP, the clock, storage, the token in Android Keystore.
 *
 * Servers start disabled and are added in Settings ▸ Advanced ▸ Tool servers. A tool that
 * may change something runs only after the user's yes (`approveDeviceAct`, in the
 * handler). A failed, refused or timed-out call is reported as failed, or as unknown for a
 * tool that may have changed something, never as an empty success (CLAUDE.md rule 3). The
 * token is sent only as the `Authorization` header to the server it was saved for, never
 * logged, never shown back, never in the snapshot.
 */

import type { ToolResult } from "../types";
import { coreCall } from "../core";
import { readJson, writeJson, type KV } from "../memory/store";
import { resilientFetch } from "../tools/httpClient";

/** The servers (never their tokens: those are in Keystore, `mcpToken_<id>`). */
export const MCP_SERVERS_KEY = "jarvis.android.mcp.servers.v1";
export const PROTOCOL_VERSION = "2025-06-18";
/** How long one request of a listing (initialize, each page) may take. */
export const LIST_TIMEOUT_MS = 10_000;
/** How long a tool call may take. */
export const CALL_TIMEOUT_MS = 30_000;
/** A listing is used this long before it is asked for again. */
export const LIST_TTL_MS = 10 * 60_000;
export const MAX_SERVERS = 8;
/** `tools/list` pages read at most, and raw tools kept at most (the core takes 64). */
const MAX_PAGES = 10;
const MAX_RAW_TOOLS = 200;
const TOKEN_MAX = 4_096;
const ID = /^[a-f0-9]{16}$/;

// ── The core's decisions (core/src/remote/mcp.rs) ───────────────────────────────────

/** A tool a server lends, as the core accepted it. */
export interface McpTool {
  name: string;
  title: string;
  description: string;
  /** Runs without asking; false: asks the user first. */
  readOnly: boolean;
  /** Why it is read-only or may change something (for Settings). */
  why: string;
  inputSchema: Record<string, unknown>;
}

export interface McpRefused {
  name: string;
  reason: string;
}

export interface ServerCheck {
  ok: boolean;
  reason?: string;
  label: string;
  url: string;
  host: string;
  private: boolean;
}

/** May this server be used, under this name, at this address? The address is parsed by
 *  the WHATWG parser (as the fetch will parse it) and its pieces judged by the core. */
export function checkServer(label: string, raw: string): ServerCheck {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    return {
      ok: false,
      reason: "That isn't a web address.",
      label: String(label ?? "").trim(),
      url: "",
      host: "",
      private: false,
    };
  }
  return coreCall("remote.mcp_check_server", String(label ?? ""), {
    href: u.href,
    protocol: u.protocol,
    hostname: u.hostname,
    username: u.username,
    password: u.password,
    hash: u.hash,
  });
}

interface BodyRead {
  ok: boolean;
  reason?: string;
  code?: "session";
  response?: Record<string, unknown>;
}

function readBody(status: number, contentType: string, body: string, requestId: string): BodyRead {
  return coreCall("remote.mcp_read_body", status, contentType, body, requestId);
}

interface InitVerdict {
  ok: boolean;
  summary: string;
  protocolVersion: string;
  sessionId: string;
  serverName: string;
}

function readInitialize(response: unknown, sessionHeader: string, label: string): InitVerdict {
  return coreCall("remote.mcp_read_initialize", response ?? null, sessionHeader, label);
}

interface Page {
  ok: boolean;
  summary: string;
  tools: unknown[];
  nextCursor?: string;
}

function readToolsPage(response: unknown, label: string): Page {
  return coreCall("remote.mcp_read_tools_page", response ?? null, label);
}

/** A whole `tools/list` (every page's tools, in order) → the tools JARVIS may use. */
export function sanitizeTools(tools: readonly unknown[]): {
  tools: McpTool[];
  refused: McpRefused[];
  summary: string;
} {
  return coreCall("remote.mcp_sanitize_tools", tools);
}

/** The model's arguments (a JSON object as text) against the tool's schema. */
export function checkCall(
  tool: McpTool,
  argsText: string,
): { ok: boolean; reason?: string; arguments?: Record<string, unknown> } {
  return coreCall("remote.mcp_check_call", tool, argsText);
}

/** The approval card's body: the tool and each argument. */
export function callSummary(tool: McpTool, args: Record<string, unknown>): string {
  return coreCall("remote.mcp_call_summary", tool, args);
}

interface CallExpect {
  serverLabel: string;
  tool: string;
  mayChange: boolean;
}

/** A `tools/call` response as the model sees it: fenced and capped, or a failure. */
export function readCall(response: unknown, expect: CallExpect): ToolResult {
  return coreCall("remote.mcp_read_call", response ?? null, expect);
}

/** A call that got no readable answer (`status` 0: nothing came back). */
export function callFailure(
  status: number,
  timedOut: boolean,
  reason: string,
  expect: CallExpect,
): ToolResult {
  return coreCall("remote.mcp_call_failure", status, timedOut, reason, expect);
}

/** One enabled server as the palette knows it: its tools once listed, null before. */
export interface McpPaletteServer {
  label: string;
  tools: readonly McpTool[] | null;
}

/** The servers and their tools by name and argument names, for `mcp_tool`'s description. */
export function toolsBrief(servers: readonly McpPaletteServer[]): string {
  return coreCall("remote.mcp_tools_brief", servers);
}

/** `mcp_tool` `list` for one server, for the user: how many tools and their names. */
export function toolsSummary(label: string, tools: readonly McpTool[]): string {
  return coreCall("remote.mcp_tools_summary", label, tools);
}

/** `mcp_tool` `list` for one server, for the model alone (the result's note): each tool's
 *  description and arguments, fenced. */
export function toolsNote(label: string, tools: readonly McpTool[]): string {
  return coreCall("remote.mcp_tools_note", label, tools);
}

// ── The token, in Android Keystore ───────────────────────────────────────────────────

/** Where a server's token is kept: Keystore on the phone (`keystoreTokens`), a map in tests. */
export interface McpTokenStore {
  get(id: string): Promise<string | null>;
  /** True once it is stored securely. */
  set(id: string, token: string): Promise<boolean>;
  delete(id: string): Promise<boolean>;
}

type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

/** The tokens through the existing Keystore bridge (`config_secret_*`, SecureSecretStore.kt
 *  takes names `mcpToken_<16 hex>`). Without the Android app every call fails, and a server
 *  with a token can't be added. */
export function keystoreTokens(invoke: Invoke): McpTokenStore {
  const name = (id: string) => `mcpToken_${id}`;
  const ok = (r: unknown) => !!r && typeof r === "object" && (r as { ok?: unknown }).ok === true;
  return {
    async get(id) {
      try {
        const r = (await invoke("plugin:phone|config_secret_get", { name: name(id) })) as {
          ok?: boolean;
          present?: boolean;
          value?: unknown;
        };
        return ok(r) && r.present && typeof r.value === "string" ? r.value : null;
      } catch {
        return null;
      }
    },
    async set(id, token) {
      try {
        return ok(await invoke("plugin:phone|config_secret_set", { name: name(id), value: token }));
      } catch {
        return false;
      }
    },
    async delete(id) {
      try {
        return ok(await invoke("plugin:phone|config_secret_delete", { name: name(id) }));
      } catch {
        return false;
      }
    },
  };
}

// ── The client ──────────────────────────────────────────────────────────────────────

/** One server as stored (public: no token). */
export interface McpServer {
  id: string;
  label: string;
  url: string;
  enabled: boolean;
  hasToken: boolean;
}

export type McpStatus = "idle" | "testing" | "ready" | "failed";

/** One server as Settings shows it. */
export interface McpServerView extends McpServer {
  status: McpStatus;
  /** One sentence: what the last listing found, or why it failed. */
  summary: string;
  serverName: string;
  tools: readonly McpTool[];
  refused: readonly McpRefused[];
  checkedAt: number;
}

/** What Settings shows. A new object on every change (useSyncExternalStore). */
export interface McpSnapshot {
  servers: readonly McpServerView[];
}

/** A call ready to run: checked, with the summary the approval card shows. */
export interface McpPrepared {
  ready: true;
  server: McpServer;
  tool: McpTool;
  arguments: Record<string, unknown>;
  mayChange: boolean;
  summary: string;
}

/** What the dispatcher's handler needs (DispatchDeps.mcp). */
export interface McpDeps {
  palette(): readonly McpPaletteServer[];
  list(server?: string): Promise<ToolResult>;
  prepare(
    server: string,
    tool: string,
    argsText: string,
  ): Promise<McpPrepared | { ready: false; result: ToolResult }>;
  run(call: McpPrepared): Promise<ToolResult>;
}

/** `fetch` as `resilientFetch` takes it (url, init, timeout). */
export type McpFetch = (url: string, init: RequestInit, timeoutMs: number) => Promise<Response>;

interface Session {
  sessionId: string;
  protocolVersion: string;
}

interface Listing {
  tools: McpTool[];
  refused: McpRefused[];
  summary: string;
  serverName: string;
  fetchedAt: number;
}

type Sent =
  | { ok: true; response: Record<string, unknown>; sessionHeader: string }
  | { ok: false; status: number; timedOut: boolean; reason: string; code?: "session" };

function randomId(): string {
  const bytes = new Uint8Array(8);
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A stored record, held to the same checks as a new one: storage is never trusted. */
function cleanServer(value: unknown): McpServer | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !ID.test(v.id)) return null;
  const check = checkServer(String(v.label ?? ""), String(v.url ?? ""));
  if (!check.ok) return null;
  return {
    id: v.id,
    label: check.label,
    url: check.url,
    enabled: v.enabled === true,
    hasToken: v.hasToken === true,
  };
}

const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class McpClient implements McpDeps {
  private readonly listeners = new Set<() => void>();
  private list_: McpServer[];
  private readonly sessions = new Map<string, Session>();
  private readonly listings = new Map<string, Listing>();
  private readonly views = new Map<
    string,
    Pick<McpServerView, "status" | "summary" | "checkedAt">
  >();
  private readonly tokens_ = new Map<string, string>();
  private readonly serverNames = new Map<string, string>();
  private readonly fetching = new Map<string, Promise<Listing | string>>();
  private snap: McpSnapshot = { servers: [] };
  private seq = 0;
  private readonly now: () => number;
  private readonly fetch: McpFetch;

  constructor(
    private readonly store: KV,
    private readonly tokens: McpTokenStore,
    private readonly opts: {
      fetch?: McpFetch;
      now?: () => number;
      listTimeoutMs?: number;
      callTimeoutMs?: number;
    } = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.fetch = opts.fetch ?? resilientFetch;
    const stored = readJson<unknown>(store, MCP_SERVERS_KEY, []);
    const seen = new Set<string>();
    this.list_ = (Array.isArray(stored) ? stored : [])
      .map(cleanServer)
      .filter((s): s is McpServer => {
        if (!s || seen.has(s.id) || seen.has(s.label.toLowerCase())) return false;
        seen.add(s.id);
        seen.add(s.label.toLowerCase());
        return true;
      })
      .slice(0, MAX_SERVERS);
    this.save();
  }

  // ── What Settings reads ──

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): McpSnapshot => this.snap;

  servers(): readonly McpServer[] {
    return this.list_;
  }

  private save(): void {
    writeJson(this.store, MCP_SERVERS_KEY, this.list_);
    this.publish();
  }

  private publish(): void {
    this.snap = {
      servers: this.list_.map((s) => {
        const listing = this.listings.get(s.id);
        const view = this.views.get(s.id);
        return {
          ...s,
          status: view?.status ?? "idle",
          summary: view?.summary ?? "",
          checkedAt: view?.checkedAt ?? 0,
          serverName: listing?.serverName ?? "",
          tools: listing?.tools ?? [],
          refused: listing?.refused ?? [],
        };
      }),
    };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* a UI observer must never break the client */
      }
    }
  }

  private forgetState(id: string): void {
    this.sessions.delete(id);
    this.listings.delete(id);
    this.views.delete(id);
  }

  /** Add a server, disabled. The token (optional) goes to Keystore first; a server whose
   *  token can't be stored securely isn't added. */
  async add(input: {
    label: string;
    url: string;
    token?: string;
  }): Promise<{ ok: boolean; summary: string }> {
    const check = checkServer(input.label, input.url);
    if (!check.ok) return { ok: false, summary: check.reason ?? "That server can't be used." };
    if (this.list_.length >= MAX_SERVERS)
      return { ok: false, summary: `JARVIS takes at most ${MAX_SERVERS} MCP servers.` };
    if (this.list_.some((s) => sameLabel(s.label, check.label)))
      return { ok: false, summary: `There is already a server called ${check.label}.` };
    const token = String(input.token ?? "").trim();
    if (token.length > TOKEN_MAX || /[\s\u0000-\u001f\u007f]/.test(token))
      return { ok: false, summary: "That token can't be used: it has spaces or is too long." };
    let id = randomId();
    while (this.list_.some((s) => s.id === id)) id = randomId();
    if (token && !(await this.tokens.set(id, token)))
      return {
        ok: false,
        summary: "The token couldn't be stored securely on this phone, so the server wasn't added.",
      };
    this.list_ = [
      ...this.list_,
      { id, label: check.label, url: check.url, enabled: false, hasToken: !!token },
    ];
    this.save();
    return { ok: true, summary: `${check.label} added. Turn it on to let JARVIS use it.` };
  }

  /** Remove a server and its token. */
  async remove(id: string): Promise<void> {
    const server = this.list_.find((s) => s.id === id);
    if (!server) return;
    this.list_ = this.list_.filter((s) => s.id !== id);
    this.forgetState(id);
    this.tokens_.delete(id);
    this.save();
    if (server.hasToken) await this.tokens.delete(id);
  }

  setEnabled(id: string, enabled: boolean): void {
    this.list_ = this.list_.map((s) => (s.id === id ? { ...s, enabled } : s));
    this.save();
  }

  /** Settings' Test: a fresh session and listing, whether the server is on or not. */
  async test(id: string): Promise<McpServerView | null> {
    const server = this.list_.find((s) => s.id === id);
    if (!server) return null;
    this.forgetState(id);
    await this.listing(server, true);
    return this.snap.servers.find((s) => s.id === id) ?? null;
  }

  // ── HTTP ──

  private async token(server: McpServer): Promise<string | null> {
    if (!server.hasToken) return "";
    const known = this.tokens_.get(server.id);
    if (known) return known;
    const token = await this.tokens.get(server.id);
    if (token) this.tokens_.set(server.id, token);
    return token;
  }

  /** One POST. A request (`method` with an id) reads its response; a notification (no
   *  id) only needs a 2xx. */
  private async post(
    server: McpServer,
    message: { method: string; params?: Record<string, unknown> },
    session: Session | null,
    timeoutMs: number,
    notification = false,
  ): Promise<Sent> {
    const token = await this.token(server);
    if (token === null)
      return {
        ok: false,
        status: 0,
        timedOut: false,
        reason: "its token couldn't be read from this phone's secure storage",
      };
    const id = `jarvis-${++this.seq}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (session) {
      headers["MCP-Protocol-Version"] = session.protocolVersion;
      if (session.sessionId) headers["Mcp-Session-Id"] = session.sessionId;
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const body = JSON.stringify(
      notification ? { jsonrpc: "2.0", ...message } : { jsonrpc: "2.0", id, ...message },
    );
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await this.fetch(
        server.url,
        {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
          // The token goes to this address only: a redirect is refused, not followed.
          redirect: "manual",
          credentials: "omit",
          maxRedirections: 0,
        } as RequestInit,
        timeoutMs + 1_000,
      );
      const status = res.type === "opaqueredirect" ? 302 : res.status;
      if (notification) {
        return status >= 200 && status < 300
          ? { ok: true, response: {}, sessionHeader: "" }
          : { ok: false, status, timedOut: false, reason: `it answered HTTP ${status}` };
      }
      const text = status >= 200 && status < 300 ? await res.text() : "";
      const read = readBody(status, res.headers.get("content-type") ?? "", text, id);
      if (!read.ok || !read.response)
        return {
          ok: false,
          status,
          timedOut: false,
          reason: read.reason ?? "its answer couldn't be read",
          ...(read.code ? { code: read.code } : {}),
        };
      return {
        ok: true,
        response: read.response,
        sessionHeader: res.headers.get("mcp-session-id") ?? "",
      };
    } catch (err) {
      const seconds = Math.round(timeoutMs / 1000);
      return timedOut
        ? {
            ok: false,
            status: 0,
            timedOut: true,
            reason: `it didn't answer within ${seconds} seconds`,
          }
        : {
            ok: false,
            status: 0,
            timedOut: false,
            reason: `JARVIS couldn't reach it (${String((err as Error)?.message ?? err).slice(0, 160)})`,
          };
    } finally {
      clearTimeout(timer);
    }
  }

  /** initialize, then notifications/initialized: a session, or why not. */
  private async connect(server: McpServer): Promise<Session | string> {
    const timeout = this.opts.listTimeoutMs ?? LIST_TIMEOUT_MS;
    const sent = await this.post(
      server,
      {
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "jarvis-android", title: "JARVIS", version: "1" },
        },
      },
      null,
      timeout,
    );
    if (!sent.ok) return `${server.label} couldn't start a session: ${sent.reason}.`;
    const init = readInitialize(sent.response, sent.sessionHeader, server.label);
    if (!init.ok) return init.summary;
    const session = { sessionId: init.sessionId, protocolVersion: init.protocolVersion };
    const ack = await this.post(
      server,
      { method: "notifications/initialized" },
      session,
      timeout,
      true,
    );
    if (!ack.ok) return `${server.label} didn't accept the session: ${ack.reason}.`;
    this.sessions.set(server.id, session);
    if (init.serverName) this.serverNames.set(server.id, init.serverName);
    return session;
  }

  private async session(server: McpServer): Promise<Session | string> {
    return this.sessions.get(server.id) ?? this.connect(server);
  }

  /** Every page of tools/list, sanitized by the core. Restarts the session once when the
   *  server has forgotten it. */
  private async fetchListing(server: McpServer, retried = false): Promise<Listing | string> {
    const session = await this.session(server);
    if (typeof session === "string") return session;
    const timeout = this.opts.listTimeoutMs ?? LIST_TIMEOUT_MS;
    const raw: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES && raw.length < MAX_RAW_TOOLS; page++) {
      const sent = await this.post(
        server,
        { method: "tools/list", ...(cursor ? { params: { cursor } } : {}) },
        session,
        timeout,
      );
      if (!sent.ok) {
        if (sent.code === "session" && !retried) {
          this.sessions.delete(server.id);
          return this.fetchListing(server, true);
        }
        return `${server.label} couldn't list its tools: ${sent.reason}.`;
      }
      const read = readToolsPage(sent.response, server.label);
      if (!read.ok) return read.summary;
      raw.push(...read.tools.slice(0, MAX_RAW_TOOLS - raw.length));
      cursor = read.nextCursor;
      if (!cursor) break;
    }
    const clean = sanitizeTools(raw);
    return {
      ...clean,
      serverName: this.serverNames.get(server.id) ?? "",
      fetchedAt: this.now(),
    };
  }

  /** The listing to use: a fresh one in memory, or a new one (one request at a time per
   *  server). A string says why there is none. */
  private async listing(server: McpServer, force = false): Promise<Listing | string> {
    const known = this.listings.get(server.id);
    if (!force && known && this.now() - known.fetchedAt < LIST_TTL_MS) return known;
    let pending = this.fetching.get(server.id);
    if (!pending) {
      this.views.set(server.id, { status: "testing", summary: "", checkedAt: 0 });
      this.publish();
      pending = this.fetchListing(server).finally(() => this.fetching.delete(server.id));
      this.fetching.set(server.id, pending);
    }
    const got = await pending;
    // Removed while it was listing: nothing is kept.
    if (!this.list_.some((s) => s.id === server.id)) return got;
    if (typeof got === "string") {
      this.listings.delete(server.id);
      this.views.set(server.id, { status: "failed", summary: got, checkedAt: this.now() });
    } else {
      this.listings.set(server.id, got);
      this.views.set(server.id, {
        status: "ready",
        summary: got.summary,
        checkedAt: got.fetchedAt,
      });
    }
    this.publish();
    return got;
  }

  // ── What the model calls (through mcp_tool and the dispatcher only) ──

  private enabledServers(): McpServer[] {
    return this.list_.filter((s) => s.enabled);
  }

  /** The enabled servers for the palette: `mcp_tool` is offered while there is one. */
  palette(): readonly McpPaletteServer[] {
    return this.enabledServers().map((s) => ({
      label: s.label,
      tools: this.listings.get(s.id)?.tools ?? null,
    }));
  }

  /** The enabled server the model named, or the only one; or why not. */
  private pick(name: string): McpServer | ToolResult {
    const on = this.enabledServers();
    const names = on.map((s) => s.label).join(", ") || "none";
    if (!on.length)
      return {
        ok: false,
        error: "capability_unavailable",
        summary:
          "No MCP server is turned on. The user can add one in Settings ▸ Advanced ▸ Tool servers.",
      };
    const wanted = String(name ?? "").trim();
    if (!wanted) {
      if (on.length === 1) return on[0]!;
      return {
        ok: false,
        error: "bad_arguments",
        summary: `Name the server in server: ${names}.`,
      };
    }
    const found = on.find((s) => sameLabel(s.label, wanted));
    return (
      found ?? {
        ok: false,
        error: "unknown_server",
        summary: `There is no MCP server called "${wanted.slice(0, 40)}" turned on. Servers: ${names}.`,
      }
    );
  }

  /** `mcp_tool` `list`: one server's tools (or every enabled server's). The user's summary
   *  names them; the fenced catalogue and how to call a tool go to the model in `note`. A
   *  reply composed from the results quotes summaries (device run 2026-12-18). */
  async list(name = ""): Promise<ToolResult> {
    const on = this.enabledServers();
    let targets: McpServer[] = on;
    if (String(name ?? "").trim() || on.length <= 1) {
      const one = this.pick(name);
      if ("ok" in one) return one;
      targets = [one];
    }
    const said: string[] = [];
    const notes: string[] = [];
    for (const target of targets) {
      const got = await this.listing(target);
      if (typeof got === "string") said.push(got);
      else {
        said.push(toolsSummary(target.label, got.tools));
        notes.push(toolsNote(target.label, got.tools));
      }
    }
    return notes.length
      ? { ok: true, summary: said.join(" "), note: notes.join("\n\n") }
      : { ok: false, error: "mcp_unavailable", summary: said.join(" ") };
  }

  /** `mcp_tool` `call`, first half: the server, the tool and its arguments, checked. The
   *  handler asks the user next when the tool may change something. */
  async prepare(
    serverName: string,
    toolName: string,
    argsText: string,
  ): Promise<McpPrepared | { ready: false; result: ToolResult }> {
    const no = (result: ToolResult) => ({ ready: false as const, result });
    const server = this.pick(serverName);
    if ("ok" in server) return no(server);
    const name = String(toolName ?? "").trim();
    let got = await this.listing(server);
    // A tool the cached listing doesn't have may be new: ask once more.
    if (typeof got !== "string" && !got.tools.some((t) => t.name === name))
      got = await this.listing(server, true);
    if (typeof got === "string") return no({ ok: false, error: "mcp_unavailable", summary: got });
    const tool = got.tools.find((t) => t.name === name);
    if (!tool) {
      const refused = got.refused.find((r) => r.name === name);
      const names = got.tools.map((t) => t.name).join(", ") || "none";
      return no({
        ok: false,
        error: "unknown_tool",
        summary: refused
          ? `JARVIS doesn't use ${server.label}'s tool "${name.slice(0, 64)}": ${refused.reason}.`
          : `${server.label} has no tool called "${name.slice(0, 64)}". It has: ${names}.`,
        // The model's next step, not the user's: a failure reply quotes the summary word
        // for word (device run 2026-12-18).
        ...(refused
          ? {}
          : { note: `Use action "list" on ${server.label} to see each tool's arguments.` }),
      });
    }
    const check = checkCall(tool, String(argsText ?? ""));
    if (!check.ok || !check.arguments)
      return no({
        ok: false,
        error: "bad_arguments",
        summary: `Nothing was sent to ${server.label}: ${check.reason ?? "the arguments don't fit"}.`,
      });
    return {
      ready: true,
      server,
      tool,
      arguments: check.arguments,
      mayChange: !tool.readOnly,
      summary: callSummary(tool, check.arguments),
    };
  }

  /** `mcp_tool` `call`, second half: run it (after the user's yes, for a may-change tool). */
  async run(call: McpPrepared, retried = false): Promise<ToolResult> {
    const expect = {
      serverLabel: call.server.label,
      tool: call.tool.name,
      mayChange: call.mayChange,
    };
    const server = this.list_.find((s) => s.id === call.server.id && s.enabled);
    if (!server)
      return {
        ok: false,
        error: "capability_unavailable",
        summary: `${call.server.label} was turned off or removed, so nothing was sent to it.`,
      };
    const session = await this.session(server);
    if (typeof session === "string")
      return { ok: false, error: "mcp_unavailable", summary: `${session} Nothing was run.` };
    const sent = await this.post(
      server,
      { method: "tools/call", params: { name: call.tool.name, arguments: call.arguments } },
      session,
      this.opts.callTimeoutMs ?? CALL_TIMEOUT_MS,
    );
    if (!sent.ok) {
      // A server that forgot the session didn't run anything: start again, once.
      if (sent.code === "session" && !retried) {
        this.sessions.delete(server.id);
        return this.run(call, true);
      }
      return callFailure(sent.status, sent.timedOut, sent.reason, expect);
    }
    return readCall(sent.response, expect);
  }
}
