/**
 * Shared types and constants for the PC link: connection state, config, options,
 * the minimal WebSocket surface, protocol version and link-liveness timings.
 */

import type { DeviceIdentityBridge } from "./identity";

/** Live connection state, surfaced to the pairing UI. */
export type RemoteState =
  | "idle" // never configured / not connecting
  | "connecting"
  | "online" // socket open + authorized (we've seen the backend speak)
  | "offline" // closed or failed; auto-reconnecting
  | "unauthorized"; // identity, pin, scope, or origin rejected — won't auto-retry

/** Where to reach the PC. Persisted by the hook in localStorage. */
export interface RemotePCConfig {
  /** IP or hostname of the PC, e.g. "192.168.1.20". */
  host: string;
  /** A second address to try automatically when `host` is unreachable — typically
   *  the PC's Tailscale IP, picked up from the pairing QR when both were on the
   *  same Wi-Fi. Lets the phone reach the PC from a different network with no
   *  manual "which network am I on" step: we just try both and use whichever
   *  answers. */
  altHost?: string;
  /** Backend port. The desktop backend listens on 8765. */
  port?: number;
  /** Use wss:// instead of ws:// (for a TLS-terminated link). */
  secure?: boolean;
  /** Optional test/display hint. Production identity comes from Android Keystore. */
  deviceId?: string;
  /** Host public identity pinned from the expiring pairing QR. */
  hostId?: string;
  hostFingerprint?: string;
  hostPublicKey?: string;
  /** Public, expiring, single-use challenge identifier from the pairing QR. */
  pairingChallengeId?: string;
  /** 6-digit pairing PIN shown on the PC screen (NOT in the QR) and typed in by
   *  the user. Sent once with pairing.claim as the human-present proof; unused
   *  after pairing (reconnects authenticate with a signed auth.response). Never
   *  persisted — held only for the life of this connection. */
  pin?: string;
  deviceName?: string;
}

/** One of the PC's network adapters, for waking it with Wake-on-LAN: the PC names
 *  them in its (signed) auth.ready, wired first. */
export interface WakeTarget {
  mac: string;
  ip: string;
}

/** How long `wake` waits for the PC to come back online. From sleep it's seconds;
 *  from shut down it's a boot, a sign-in and JARVIS starting with Windows. */
export const PC_WAKE_WAIT_MS = 60_000;

/** One raw backend event, forwarded to the HUD (step feed, status, warnings…). */
export interface RemoteEvent {
  event: string;
  data: unknown;
  taskId?: string;
  seq?: number;
  version?: number;
}

/** Minimal browser-WebSocket surface we rely on (browser + Node 24 global both fit). */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
export type WebSocketCtor = new (url: string, protocols?: string | string[]) => WebSocketLike;

export interface RemotePCOptions extends RemotePCConfig {
  /** Sanitized metadata from the authenticated, host-signed handshake only. */
  onPeerInfo?: (info: { appVersion: string }) => void;
  /** Every backend event, in order — drive the live step feed / status from this. */
  onEvent?: (ev: RemoteEvent) => void;
  /** Connection-state changes, for the pairing UI's status pill. */
  onStateChange?: (state: RemoteState) => void;
  /** The PC's network adapters for Wake-on-LAN, each time it accepts this phone. */
  onWakeTargets?: (targets: WakeTarget[]) => void;
  /** Give up on a task after this many ms with NO event from the PC. Default 210s —
   *  MUST exceed the desktop's cold browser-launch budget (browser.py `_LAUNCH_TIMEOUT`
   *  = 150s) plus its first plan/step, or the phone aborts a launch the PC is still
   *  legitimately doing (the "searched but errored just before playing" bug). */
  taskIdleTimeoutMs?: number;
  /** Absolute cap for one task, however lively. Default 15 min. */
  taskMaxMs?: number;
  /** How long to wait for the user to answer a mid-task prompt. Default 5 min. */
  awaitingUserTimeoutMs?: number;
  /** How long to wait for the socket to come online before a task. Default 8s. */
  connectTimeoutMs?: number;
  /** Maximum time for a TCP/WebSocket dial to open. Default 8s; a blackholed
   * address must not prevent trying the next route indefinitely. */
  socketOpenTimeoutMs?: number;
  /** How long to wait for the silent LAN-reachability probe to open before giving
   *  up and staying on the cross-network link. Default 2.5s. */
  lanProbeTimeoutMs?: number;
  /** Base reconnect delay; backs off up to 15s. Default 3s. */
  reconnectMs?: number;
  /** Injected WebSocket constructor (tests / Node). Defaults to the global. */
  WebSocketImpl?: WebSocketCtor;
  /** Native identity bridge injection for deterministic protocol tests. */
  identityBridge?: DeviceIdentityBridge;
}

export const OPEN = 1;

export const PROTOCOL_VERSION = 2;
/** The PC sends a signed `link.ping` every 20s. Once one has arrived on a connection,
 *  this much silence means the socket is half-open (Wi-Fi→cellular switch, NAT
 *  timeout, a WebView frozen in the background) even though readyState still says
 *  OPEN — so drop it and redial instead of swallowing the next task for minutes. */
export const LINK_SILENCE_MS = 50_000;
export const LINK_CHECK_MS = 5_000;
