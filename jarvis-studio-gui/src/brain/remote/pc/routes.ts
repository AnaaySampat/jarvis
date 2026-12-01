/**
 * Reaching the PC: which addresses to dial (cross-network Tailscale first, LAN
 * second), the ws(s) URL, the one-shot silent LAN reachability probe, and the
 * Wake-on-LAN target list the PC advertises.
 */

import { normMac } from "../tv";
import type { RemotePCConfig, WakeTarget, WebSocketCtor, WebSocketLike } from "./types";

export function isTailscaleHost(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  const parts = normalized.split(".").map(Number);
  return (
    normalized.endsWith(".ts.net") ||
    normalized.startsWith("fd7a:115c:a1e0:") ||
    (parts.length === 4 &&
      parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
      parts[0] === 100 &&
      parts[1] >= 64 &&
      parts[1] <= 127)
  );
}

/** The PC's `wake` list from auth.ready, kept only if well-formed (at most 4). */
export function sanitizeWakeTargets(value: unknown): WakeTarget[] {
  if (!Array.isArray(value)) return [];
  const out: WakeTarget[] = [];
  for (const row of value.slice(0, 4)) {
    const mac = normMac((row as { mac?: unknown } | null)?.mac);
    const ip = String((row as { ip?: unknown } | null)?.ip ?? "");
    if (mac && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) out.push({ mac, ip });
  }
  return out;
}

/** The candidate addresses and which one is current. */
export class HostRoutes {
  /** Candidate addresses to dial — the CROSS-network `altHost` (Tailscale) FIRST,
   *  then the direct LAN `host` if distinct. Cross-first because the Tailscale
   *  address reaches the PC from any network, whereas a LAN IP only answers on the
   *  local Wi-Fi (and burns a connect timeout everywhere else). Cycled on every
   *  failed/dropped connection (see scheduleReconnect) so the phone still finds
   *  whichever network actually reaches the PC with no user action. */
  hosts: string[];
  hostIdx = 0;
  /** The direct LAN address (`opts.host`), kept explicitly so the silent probe
   *  always knows where to test for same-network reachability regardless of the
   *  cross-first dial order. Empty when the user never had a LAN address. */
  private lanHost: string;
  /** One-shot guard: once we've probed the LAN (success or not), don't probe again
   *  this session. */
  private probedLan = false;

  constructor(
    private readonly cfg: RemotePCConfig,
    opts: { host: string; altHost?: string; secure?: boolean },
  ) {
    this.lanHost = (opts.host || "").trim();
    this.hosts = [opts.altHost, opts.host]
      .map((h) => (h || "").trim())
      .filter((h, i, arr) => h && arr.indexOf(h) === i);
    // Old QR records can contain both a LAN and a Tailscale address. The host
    // refuses unencrypted LAN by default, so retrying it only delays recovery.
    // Direct LAN fallback remains available when TLS protects the connection.
    if (!opts.secure && this.hosts.some(isTailscaleHost)) {
      this.hosts = this.hosts.filter(isTailscaleHost);
    }
  }

  /** The ws(s):// URL we dial. Defaults to whichever
   *  candidate address `hostIdx` currently points at (see scheduleReconnect); pass an
   *  explicit host for the LAN probe. */
  url(host: string = this.hosts[this.hostIdx] || this.cfg.host): string {
    const scheme = this.cfg.secure ? "wss" : "ws";
    const port = this.cfg.port ?? 8765;
    const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    return `${scheme}://${authority}:${port}/`;
  }

  get active(): string {
    return this.hosts[this.hostIdx] || this.cfg.host || "";
  }

  /** Autonomous network switching: every failed/dropped attempt tries the OTHER
   *  known address next (plain LAN vs. Tailscale). */
  cycle(): void {
    if (this.hosts.length > 1) this.hostIdx = (this.hostIdx + 1) % this.hosts.length;
  }

  /** The LAN host to probe, once per session; null when there is no distinct LAN
   *  address, we're already on it, or the probe already ran. */
  beginLanProbe(): { host: string; idx: number } | null {
    if (this.probedLan) return null;
    if (!this.lanHost) return null;
    const lanIdx = this.hosts.indexOf(this.lanHost);
    if (lanIdx < 0 || this.hostIdx === lanIdx) return null; // no distinct LAN, or already on it
    this.probedLan = true;
    return { host: this.lanHost, idx: lanIdx };
  }
}

/** Open a throwaway socket to `url` (costs the backend one extra greeting,
 *  immediately closed); call `onReachable` if it opens within `timeoutMs`. */
export function probeSocket(
  WS: WebSocketCtor,
  url: string,
  protocols: string[],
  timeoutMs: number,
  onReachable: () => void,
): void {
  let probe: WebSocketLike;
  try {
    probe = new WS(url, protocols);
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      probe.close();
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    probe.onopen = probe.onerror = probe.onclose = null;
  };
  probe.onopen = () => {
    cleanup();
    try {
      probe.close();
    } catch {
      /* ignore */
    }
    onReachable();
  };
  probe.onerror = () => {
    cleanup();
    try {
      probe.close();
    } catch {
      /* ignore */
    }
  };
  probe.onclose = () => cleanup();
}
