/**
 * RemotePC — the phone's WebSocket client for the user's paired Windows PC (Phase 3).
 *
 * This class owns the socket lifecycle (dial, reconnect with backoff, dead-link
 * detection, LAN upgrade) and composes the collaborators that hold the rest:
 * `HostSession` (handshake + host-envelope verification), `SignedOutbox` (signed
 * writes), `TaskRunner` (task protocol v2) and `ApprovalBook`.
 */

import type { ToolResult } from "../../types";
import type { WolSend } from "../tv";
import { ApprovalBook } from "./approvals";
import { objectOf } from "./envelope";
import {
  IdentityRejected,
  nativeIdentityBridge,
  withIdentityBridgeRetry,
  type DeviceIdentityBridge,
} from "./identity";
import { SignedOutbox } from "./outbox";
import { HostRoutes, probeSocket, sanitizeWakeTargets } from "./routes";
import { HostSession } from "./session";
import { TaskRunner, type HostMessage, type TaskKind } from "./tasks";
import {
  LINK_CHECK_MS,
  LINK_SILENCE_MS,
  OPEN,
  PC_WAKE_WAIT_MS,
  PROTOCOL_VERSION,
  type RemoteEvent,
  type RemotePCConfig,
  type RemotePCOptions,
  type RemoteState,
  type WakeTarget,
  type WebSocketCtor,
  type WebSocketLike,
} from "./types";

export class RemotePC {
  private cfg: RemotePCConfig;
  private opts: RemotePCOptions;
  private WS: WebSocketCtor;
  private ws: WebSocketLike | null = null;
  private _state: RemoteState = "idle";
  private manualClose = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly routes: HostRoutes;
  /** Resolvers waiting for the socket to come online (or fail). */
  private onlineWaiters: Array<(online: boolean) => void> = [];
  /** When this connection last received anything, and whether the PC speaks
   *  link.ping (older desktops don't — the silence watchdog stays off for them). */
  private lastHeardAt = 0;
  private pingSeen = false;
  private liveTimer: ReturnType<typeof setInterval> | null = null;

  private readonly connectMs: number;
  private readonly socketOpenMs: number;
  private readonly reconnectBase: number;
  private readonly lanProbeMs: number;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private incomingChain: Promise<void> = Promise.resolve();

  private readonly identity: DeviceIdentityBridge;
  private readonly session: HostSession;
  private readonly outbox: SignedOutbox;
  private readonly approvals = new ApprovalBook();
  private readonly tasks: TaskRunner;

  constructor(opts: RemotePCOptions) {
    this.opts = { ...opts };
    this.cfg = {
      host: opts.host,
      altHost: opts.altHost,
      port: opts.port,
      secure: opts.secure,
      deviceId: opts.deviceId,
      hostId: opts.hostId,
      hostFingerprint: opts.hostFingerprint,
      hostPublicKey: opts.hostPublicKey,
      pairingChallengeId: opts.pairingChallengeId,
      pin: opts.pin,
      deviceName: opts.deviceName,
    };
    this.routes = new HostRoutes(this.cfg, opts);
    const g = (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
    const impl = opts.WebSocketImpl ?? g;
    if (!impl) throw new Error("No WebSocket implementation available");
    this.WS = impl;
    // Generous: a cold handshake can spend several native-bridge retry windows, and
    // a task asked for right after the app opens should wait for it, not fail.
    this.connectMs = opts.connectTimeoutMs ?? 20_000;
    this.socketOpenMs = opts.socketOpenTimeoutMs ?? 8_000;
    this.reconnectBase = opts.reconnectMs ?? 3_000;
    this.lanProbeMs = opts.lanProbeTimeoutMs ?? 2_500;
    const identity: DeviceIdentityBridge = opts.identityBridge ?? nativeIdentityBridge;
    this.identity = identity;
    this.session = new HostSession({
      cfg: this.cfg,
      identity,
      isCurrent: (ws) => this.ws === ws,
      sendRaw: (payload, ws) => this.sendRaw(payload, ws),
    });
    this.session.deviceId = (opts.deviceId || "").trim();
    this.outbox = new SignedOutbox({
      session: this.session,
      identity,
      currentSocket: () => this.ws,
      sendRaw: (payload, ws) => this.sendRaw(payload, ws),
      bailTransient: (ws, why) => this.bailTransient(ws, why),
    });
    this.tasks = new TaskRunner({
      outbox: this.outbox,
      session: this.session,
      approvals: this.approvals,
      emit: (ev) => this.emit(ev),
      idleMs: opts.taskIdleTimeoutMs ?? 210_000,
      maxMs: opts.taskMaxMs ?? 15 * 60_000,
      awaitingMs: opts.awaitingUserTimeoutMs ?? 5 * 60_000,
    });
  }

  get state(): RemoteState {
    return this._state;
  }

  /** The ws(s):// URL we dial. Defaults to whichever
   *  candidate address `hostIdx` currently points at (see scheduleReconnect); pass an
   *  explicit host for the LAN probe. */
  url(host?: string): string {
    return this.routes.url(host);
  }

  private authProtocols(): string[] {
    return ["aura-v3"];
  }

  /** Forward an event to the UI observer; a UI callback must never break the socket. */
  private emit(ev: RemoteEvent): void {
    try {
      this.opts.onEvent?.(ev);
    } catch {
      /* a UI callback must never break the socket */
    }
  }

  // ── Connection lifecycle ────────────────────────────────────────────────────

  /** Open the socket (idempotent). Auto-reconnects on drop until close() is called. */
  connect(): void {
    this.manualClose = false;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === OPEN)) return;
    if (!this.routes.hosts.length) {
      this.setState("idle");
      return;
    }
    this.clearReconnect();
    this.setState("connecting");
    let ws: WebSocketLike;
    try {
      ws = new this.WS(this.url(), this.authProtocols());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    // Each socket owns its queues. A native bridge callback from a dead socket
    // may still be pending; it must neither block nor mutate its replacement.
    this.incomingChain = Promise.resolve();
    this.outbox.reset();
    this.session.sawChallenge = false;
    this.authTimer = setTimeout(
      () => this.bailTransient(ws, "connection did not open"),
      this.socketOpenMs,
    );
    ws.onopen = () => {
      if (this.ws !== ws) return;
      // NOTE: the backoff counter is deliberately NOT reset here. A socket that
      // opens and is then rejected (the transport gate closes a plaintext LAN dial
      // with 1008 before any auth.challenge — see the comment further down) used to
      // reset attempt to 0 on every open, so scheduleReconnect always computed
      // reconnectBase * 2^0 ≈ 3s and never climbed to the 15s cap: a permanent
      // reconnect loop, each cycle running a full native-identity handshake. The
      // reset now lives in finishAuthenticated, i.e. only once the PC has actually
      // accepted us.
      // An open socket is not trusted until the pinned host's auth.ready verifies.
      this.session.resetForOpen();
      this.lastHeardAt = Date.now();
      this.pingSeen = false;
      if (this.liveTimer) clearInterval(this.liveTimer);
      this.liveTimer = setInterval(() => {
        if (this.ws !== ws) return;
        if (this.pingSeen && Date.now() - this.lastHeardAt > LINK_SILENCE_MS) {
          this.dropDeadLink(ws, "no word from the PC in 50s");
        }
      }, LINK_CHECK_MS);
      if (this.authTimer) clearTimeout(this.authTimer);
      // A silent-server guard, NOT an identity verdict. Generous because one
      // handshake can legitimately burn several native-bridge retry windows
      // (up to ~12.6s per call); the server itself allows 3×20s. A local
      // timeout reconnects — it must never claim the identity was rejected.
      this.authTimer = setTimeout(
        () => this.bailTransient(ws, "handshake made no progress"),
        25_000,
      );
      // Recover this device's durable task index even when Android killed the
      // WebView and its in-memory Promise/cursor. The host authorizes by the
      // connection-bound device identity and replies with task.snapshot, then
      // keeps this socket subscribed to future events for those tasks.
      // Resubmit an unacknowledged task with the SAME idempotency key, or resume an
      // accepted task from its last durable event cursor. Both operations are safe
      // to repeat after an uncertain disconnect.
      // Connected over the cross-network (Tailscale) address first — now check, once,
      // whether we're actually on the PC's LAN and can silently upgrade to the direct
      // link (lower latency). Reachability of the LAN IP IS the same-network test.
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastHeardAt = Date.now();
      if (typeof ev.data === "string") {
        this.incomingChain = this.incomingChain
          .then(() => this.handleMessage(ev.data as string, ws))
          .catch((error) => {
            const why = error instanceof Error ? error.message : String(error);
            if (error instanceof IdentityRejected) this.rejectAuthentication(ws, why);
            else this.bailTransient(ws, why);
          });
      }
    };
    ws.onerror = () => {
      this.bailTransient(ws, "socket error");
    };
    ws.onclose = (ev) => this.handleClosed(ws, ev?.code, ev?.reason);
  }

  /** Socket `ws` is gone (or declared dead). `fast` redials almost at once — used
   *  when WE detected the loss, so the user isn't left on a backoff timer. */
  private handleClosed(ws: WebSocketLike, code?: number, reason?: string, fast = false): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.session.dropAuthentication();
    this.approvals.active.clear();
    if (this.liveTimer) {
      clearInterval(this.liveTimer);
      this.liveTimer = null;
    }
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    // 1008 is terminal ONLY when this connection's handshake actually engaged
    // (we saw auth.challenge). The server also closes 1008 for transport-level
    // refusals — e.g. dialing its plaintext LAN address, which the Tailscale-only
    // gate rejects before any identity exchange. Treating THAT as "identity
    // rejected" permanently bricked pairing after one bad dial; instead fall
    // through to offline + reconnect, which cycles to the other address.
    const unauthorized = code === 1008 && this.session.sawChallenge;
    if (code === 1008 || code === 4000) {
      console.error(
        `[RemotePC] closed code=${code} reason=${reason || ""} ` +
          `sawChallenge=${this.session.sawChallenge} → ${unauthorized ? "unauthorized" : "retry"}`,
      );
    }
    if (unauthorized) {
      this.setState("unauthorized");
      this.tasks.failPending("Your PC rejected this phone's identity or pairing pins.");
      this.resolveWaiters(false);
      return;
    }
    this.setState("offline");
    // The desktop owns accepted task execution. Pause the *idle* watchdog while
    // offline and keep the absolute deadline running; reconnect will replay only
    // this task's missed events after lastSeq.
    this.tasks.pauseIdleWatchdog();
    if (!this.manualClose) this.scheduleReconnect(fast);
  }

  /** A half-open socket may never deliver onclose (or only after a long TCP
   *  timeout), so treat it as closed NOW and redial; its late onclose no-ops. */
  private dropDeadLink(ws: WebSocketLike, why: string): void {
    if (this.ws !== ws) return;
    console.error(`[RemotePC] dead link: ${why} — redialing`);
    try {
      ws.close(4000, "dead link");
    } catch {
      /* ignore */
    }
    this.handleClosed(ws, 4000, "dead link", true);
  }

  /**
   * The app returned to the foreground or the network changed. A backed-off
   * reconnect timer (up to 15s, and frozen while the WebView was in the
   * background) shouldn't make the user wait, and a socket that sat through a
   * network switch is almost certainly dead even if it still looks open.
   */
  nudge(networkChanged = false): void {
    if (this.manualClose || this._state === "unauthorized" || !this.routes.hosts.length) return;
    const ws = this.ws;
    if (ws && ws.readyState === OPEN) {
      if (networkChanged || (this.pingSeen && Date.now() - this.lastHeardAt > LINK_SILENCE_MS)) {
        this.dropDeadLink(ws, networkChanged ? "network changed" : "silent after resume");
      }
      return;
    }
    if (ws && ws.readyState === 0) return; // already dialing
    this.attempt = 0;
    this.connect();
  }

  /** The PC accepted this phone: the link is online and a pending task can resume. */
  private finishAuthenticated(ws: WebSocketLike): void {
    if (this.ws !== ws || !this.session.authenticated) return;
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    // A connection only "counts" once the PC has accepted us, so this is where the
    // backoff resets (it used to be in onopen, which never let it grow).
    this.attempt = 0;
    this.setState("online");
    this.send({
      v: PROTOCOL_VERSION,
      type: "protocol.hello",
      data: {
        supported_versions: [PROTOCOL_VERSION],
        client: "aura-android",
        device_id: this.session.deviceId,
      },
    });
    this.send({
      v: PROTOCOL_VERSION,
      type: "task.list",
      data: { source_device: this.session.deviceId },
    });
    if (this.tasks.pending && !this.tasks.pending.done) this.tasks.resumePending();
    if (this.cfg.secure) this.probeLanAndUpgrade();
  }

  /** Drop a connection over a LOCAL/transient failure (flaky native bridge,
   * malformed traffic, silent server) WITHOUT claiming the identity was
   * rejected. Closing with a private code (4000) lands in onclose's normal
   * offline + auto-reconnect path, which also cycles to the other address. */
  private bailTransient(ws: WebSocketLike, why: string): void {
    if (this.ws !== ws) return;
    console.error(`[RemotePC] transient failure: ${why} — dropping link to retry`);
    // A blackholed connection need not deliver onclose promptly (or at all).
    // Detach it now; any eventual callbacks are ignored by the socket guard.
    this.handleClosed(ws, 4000, "transient failure");
    try {
      ws.close(4000, "transient failure");
    } catch {
      /* ignore */
    }
  }

  private rejectAuthentication(ws: WebSocketLike, why = "identity verification failed"): void {
    if (this.ws !== ws) return;
    console.error(`[RemotePC] identity rejected: ${why}`);
    this.session.authenticated = false;
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    this.setState("unauthorized");
    this.resolveWaiters(false);
    this.tasks.failPending("Your PC identity or phone pairing could not be verified.");
    try {
      ws.close(1008, "identity verification failed");
    } catch {
      /* ignore */
    }
  }

  private sendRaw(payload: unknown, ws: WebSocketLike = this.ws!): boolean {
    if (!ws || ws.readyState !== OPEN || this.ws !== ws) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /** Close for good — stop reconnecting and drop any in-flight task. */
  close(): void {
    this.tasks.bumpGeneration();
    this.manualClose = true;
    this.clearReconnect();
    this.session.dropAuthentication();
    this.approvals.active.clear();
    this.approvals.subscribedTaskIds.clear();
    if (this.liveTimer) {
      clearInterval(this.liveTimer);
      this.liveTimer = null;
    }
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    this.tasks.failPending("I let go of the PC link, sir.");
    this.resolveWaiters(false);
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    this.setState("idle");
  }

  private scheduleReconnect(fast = false): void {
    if (this.manualClose) return;
    this.clearReconnect();
    if (fast) {
      this.reconnectTimer = setTimeout(() => this.connect(), 250);
      return;
    }
    this.attempt += 1;
    // Autonomous network switching: every failed/dropped attempt tries the OTHER
    // known address next (plain LAN vs. Tailscale) instead of asking the user
    // which network they're on. Whichever one answers just keeps getting used.
    this.routes.cycle();
    const cap = Math.min(this.reconnectBase * 2 ** Math.max(0, this.attempt - 1), 15_000);
    const delay = Math.max(1, Math.round(cap * (0.8 + Math.random() * 0.4)));
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** Once, after connecting over the cross-network address, silently test whether the
   *  PC's LAN IP answers — if it does, we're on the same Wi-Fi and can upgrade to the
   *  direct link. Opens a throwaway socket to the LAN host (which costs the backend
   *  one extra greeting, immediately closed) and, on success, reconnects the live link
   *  to it. Never disturbs an in-flight task or live screen.
   *  ponytail: one-shot per session — a phone that JOINS the PC's Wi-Fi mid-session
   *  won't re-probe until a reconnect cycle or re-pair. Upgrade: reset probedLan on a
   *  fresh cross-host connect if that proves annoying. */
  private probeLanAndUpgrade(): void {
    if (this.tasks.pending) return;
    const target = this.routes.beginLanProbe();
    if (!target) return;
    probeSocket(this.WS, this.url(target.host), this.authProtocols(), this.lanProbeMs, () => {
      // Got busy while probing → don't tear down a live task/screen to switch.
      if (this.tasks.pending) return;
      this.reconnectTo(target.idx);
    });
  }

  /** Silently move the live link to another candidate address (the LAN upgrade). Nulls
   *  out `this.ws` FIRST so the old socket's guarded onclose no-ops — no spurious
   *  offline/reconnect flap — then dials the new host. */
  private reconnectTo(idx: number): void {
    this.routes.hostIdx = idx;
    const old = this.ws;
    this.ws = null;
    try {
      old?.close();
    } catch {
      /* ignore */
    }
    this.connect();
  }

  private setState(s: RemoteState): void {
    if (this._state === s) return;
    this._state = s;
    if (s === "online") this.resolveWaiters(true);
    if (s === "unauthorized") this.resolveWaiters(false);
    try {
      this.opts.onStateChange?.(s);
    } catch {
      /* a UI callback must never break the socket */
    }
  }

  private resolveWaiters(online: boolean): void {
    const ws = this.onlineWaiters;
    this.onlineWaiters = [];
    for (const r of ws) r(online);
  }

  /** Resolve once the socket is online, or false on timeout / terminal failure. */
  private waitForOnline(timeoutMs = this.connectMs): Promise<boolean> {
    if (this._state === "online" && this.session.authenticated && this.ws?.readyState === OPEN)
      return Promise.resolve(true);
    if (this._state === "unauthorized") return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (v: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      this.onlineWaiters.push(done);
    });
  }

  private async ensureOnline(): Promise<boolean> {
    if (this._state === "online" && this.session.authenticated && this.ws?.readyState === OPEN)
      return true;
    // A prior "unauthorized" sticks until the user re-pairs (which builds a new
    // RemotePC), so don't silently retry a known-bad identity here.
    if (this._state === "unauthorized") return false;
    this.connect();
    return this.waitForOnline();
  }

  /**
   * Switch the PC on from sleep or shut down: a Wake-on-LAN packet to each of its
   * network adapters, then wait for the link to come back. Success is the PC
   * reconnecting, never the packet leaving the phone.
   */
  async wake(targets: WakeTarget[], send: WolSend, waitMs = PC_WAKE_WAIT_MS): Promise<ToolResult> {
    if (this.isOnline) return { ok: true, summary: "The PC is already on and connected." };
    if (this._state === "unauthorized") {
      return {
        ok: false,
        summary: "This phone isn't accepted by the PC any more — pair it again.",
      };
    }
    if (!targets.length) {
      return {
        ok: false,
        error: "no_wake_target",
        summary:
          "I don't know your PC's network adapter yet. Connect to the PC once while it's on " +
          "and you're at home, then I can wake it.",
      };
    }
    let sent = 0;
    let why = "";
    for (const t of targets) {
      const r = await send(t.mac, t.ip);
      if (r.ok) sent++;
      else why = r.summary;
    }
    if (!sent) return { ok: false, summary: why || "The wake-up packet couldn't be sent." };
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      this.nudge();
      if (await this.waitForOnline(Math.min(5_000, Math.max(deadline - Date.now(), 1)))) {
        return { ok: true, summary: "Woke the PC — it's connected now." };
      }
    }
    return {
      ok: false,
      error: "pc_unreachable",
      summary:
        `I sent the PC a wake-up packet, but it didn't connect within ${Math.round(waitMs / 1000)} ` +
        "seconds. If it was shut down it may still be starting — ask again in a minute. " +
        "Otherwise: Wake-on-LAN has to be on in the PC's BIOS and in its network adapter " +
        "(Device Manager → adapter → Power Management → Allow this device to wake the " +
        "computer), the phone has to be on the same network as the PC, and JARVIS has to " +
        "start with Windows.",
    };
  }

  // ── Running a task ───────────────────────────────────────────────────────────

  /**
   * Run one whole task on the PC and resolve with its outcome. Never rejects — a
   * failure (unreachable, dropped, timed out) comes back as ok:false so the brain
   * can speak it honestly rather than throwing.
   */
  async runTask(
    goal: string,
    kind: TaskKind = "browser",
    passkey = "",
    onProgress?: (event: RemoteEvent) => void,
  ): Promise<ToolResult> {
    const g = (goal || "").trim();
    if (!g) return { ok: false, summary: "What should I do on the PC, sir?" };
    if (this.tasks.pending) {
      return { ok: false, summary: "I'm still finishing the last PC task, sir — one moment." };
    }
    const generation = this.tasks.generation;
    const online = await this.ensureOnline();
    if (generation !== this.tasks.generation) {
      return {
        ok: false,
        summary: "The PC request was cancelled before it was sent.",
        error: "cancelled",
      };
    }
    if (!online) {
      const why =
        this._state === "unauthorized"
          ? "the phone identity or host pins were rejected — scan a fresh pairing QR."
          : "open JARVIS on the PC and check Tailscale is connected on both devices.";
      return {
        ok: false,
        summary: `I can't reach your PC, sir — ${why}`,
        error: "unreachable",
      };
    }
    // Several callers can wait for the same reconnect. Only one may claim the
    // task slot once it completes; otherwise the later caller strands the first
    // task's Promise by replacing this.pending.
    if (this.tasks.pending) {
      return { ok: false, summary: "I'm still finishing the last PC task, sir — one moment." };
    }
    return this.tasks.start(g, kind, passkey, onProgress);
  }

  /** Request cancellation of the in-flight durable desktop task. */
  cancelTask(reason = "user_cancelled"): boolean {
    return this.tasks.cancelTask(reason);
  }

  /** Cancel the in-flight task, resolving with whether the cancel really went out. */
  async cancelTaskConfirmed(reason = "user_cancelled"): Promise<boolean> {
    return this.tasks.cancelTaskConfirmed(reason);
  }

  /**
   * Fire-and-forget: true here means "accepted for sending", NOT "the PC got it".
   * The signed write happens later on the outbound chain and can still be dropped.
   * Any path that TELLS THE USER something was sent must use `sendConfirmed`.
   */
  private send(payload: unknown): boolean {
    return this.outbox.send(payload);
  }

  /** Answer one exact, host-signed and unexpired approval challenge. */
  respondPermission(id: unknown, approved: boolean): boolean {
    return this.tasks.respondPermission(id, approved);
  }

  /** Answer (or skip, with "") a mid-task clarify question from the PC. */
  respondClarify(id: unknown, answer: string): void {
    this.tasks.respondClarify(id, answer);
  }

  /**
   * Send a raw `{type,data}` control message to the PC — used by the remote-desktop
   * feature for WebRTC signalling (`webrtc_offer`/`webrtc_ice`/`stop_screen`) and
   * direct input (`arm_control`/`disarm_control`/`remote_input`). Returns false if
   * the socket isn't open. Incoming replies (`webrtc_answer`/`webrtc_ice`/
   * `remote_input_ack`) arrive through the normal `onEvent` stream, so the caller
   * routes them to its `RemoteScreen` from there. Kept separate from `runTask` so
   * live-view traffic never touches the task pending-state/watchdogs.
   */
  signal(type: string, data: unknown): boolean {
    const sent = this.send({ type, data });
    this.trackSubscription(sent, type, data);
    return sent;
  }

  /** `signal()` that resolves only once the envelope actually reached the socket.
   *  Use this wherever the UI is about to tell the user the PC was told something. */
  async signalConfirmed(type: string, data: unknown): Promise<boolean> {
    const sent = await this.outbox.sendConfirmed({ type, data });
    this.trackSubscription(sent, type, data);
    return sent;
  }

  private trackSubscription(sent: boolean, type: string, data: unknown): void {
    const taskId = objectOf(data)?.task_id;
    if (sent && typeof taskId === "string" && taskId) {
      if (type === "task.subscribe") this.approvals.subscribedTaskIds.add(taskId);
      if (type === "task.unsubscribe") this.approvals.subscribedTaskIds.delete(taskId);
    }
  }

  /** True when the socket is open and authorized — safe to signal/stream. */
  get isOnline(): boolean {
    return this._state === "online" && this.session.authenticated && this.ws?.readyState === OPEN;
  }

  /** The host id pinned at pairing (from the QR), or "" before one. */
  get hostId(): string {
    return this.cfg.hostId || "";
  }

  /**
   * Check a detached signature the pinned PC made with its host key, laid out as a host
   * envelope (the signed tool listing, contracts/pc-tools-v1: the listing id in the
   * connection-nonce slot, its revision in the counter slot). The same native check every
   * host message gets, against the pins from pairing. False on a bad signature, missing
   * pins or a native failure: doubt never counts as verified.
   */
  async verifyHostSigned(input: {
    connectionNonce: string;
    counter: number;
    messageType: string;
    taskId: string;
    payloadDigest: string;
    signature: string;
  }): Promise<boolean> {
    const { hostId, hostPublicKey, hostFingerprint } = this.cfg;
    if (!hostId || !hostPublicKey || !hostFingerprint) return false;
    try {
      const verdict = await withIdentityBridgeRetry(() =>
        this.identity.verifyHostEnvelope({
          publicKey: hostPublicKey,
          expectedFingerprint: hostFingerprint,
          hostId,
          ...input,
        }),
      );
      return verdict.ok === true && verdict.verified === true;
    } catch {
      return false;
    }
  }

  /** The address we're actually connected through right now (host or the altHost
   *  we cycled to). Lets the screen view pick a bitrate that fits the path — a LAN
   *  IP can carry full quality, a Tailscale/remote hop needs a lighter stream. */
  get activeHost(): string {
    return this.routes.active;
  }

  // ── Incoming backend events ──────────────────────────────────────────────────

  private async handleMessage(
    raw: string,
    ws: WebSocketLike,
    alreadyVerified = false,
  ): Promise<void> {
    if (this.ws !== ws) return;
    let msg: HostMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.event !== "string") return;
    const event = msg.event;
    const data = msg.data;
    if (event === "auth.challenge") {
      if (!data || typeof data !== "object") throw new Error("invalid auth challenge");
      await this.session.handleAuthChallenge(data as Record<string, unknown>, ws);
      return;
    }
    if (event === "auth.denied") {
      this.session.sawChallenge = true;
      throw new IdentityRejected("the PC denied this phone's identity or pairing claim");
    }
    if (event === "auth.pairing_required") {
      // Pairing is initiated only from the already pinned QR challenge. The
      // server asks only after the normal Keystore authentication proved that
      // this public key is not registered yet.
      await this.session.handlePairingRequired(ws);
      return;
    }
    if (!alreadyVerified) {
      const verified = await this.session.verifyHostMessage(msg as Record<string, unknown>, ws);
      if (this.ws !== ws) return;
      if (!verified) {
        throw new Error("invalid host protocol signature");
      }
    }
    if (event === "auth.ready") {
      const ready = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      if (!ready || ready.device_id !== this.session.deviceId) {
        throw new Error("authenticated device mismatch");
      }
      this.session.authenticated = true;
      // A successful signed ready consumes the human-present pairing secret.
      delete this.cfg.pin;
      delete this.opts.pin;
      try {
        this.opts.onPeerInfo?.({
          appVersion:
            typeof ready.app_version === "string" &&
            /^\d{1,3}(\.\d{1,3}){2}([+-][a-z0-9.]{1,24})?$/.test(ready.app_version)
              ? ready.app_version
              : "",
        });
      } catch {
        /* Metadata observers cannot break authentication. */
      }
      const wake = sanitizeWakeTargets(ready.wake);
      if (wake.length) {
        try {
          this.opts.onWakeTargets?.(wake);
        } catch {
          /* a UI callback must never break the socket */
        }
      }
      this.finishAuthenticated(ws);
      return;
    }
    if (!this.session.authenticated) throw new Error("message arrived before authentication");
    if (event === "link.ping") {
      this.pingSeen = true; // keepalive only — nothing for the UI
      return;
    }
    await this.tasks.handleEvent(
      raw,
      msg,
      event,
      () => this.ws === ws,
      (next) => this.handleMessage(next, ws, true),
    );
  }
}
