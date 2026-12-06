/**
 * "Is anything on this Wi-Fi?" — a bounded scan of one /24 for devices with a known
 * local web API. It only reads each address's home page: nothing is configured, paired
 * or switched on by a scan, and no state is changed.
 *
 * The phone's own subnet is not available to the WebView (Android exposes no such API
 * there), so the user confirms the prefix once — the Smart-home page suggests the usual
 * one and links to where Android shows it. Everything after that is plain HTTP through
 * `resilientFetch`, so it works on a phone with no extra permission.
 */

import { resilientFetch } from "../tools/httpClient";
import type { DeviceKind, SmartProtocol } from "./types";

export interface FoundDevice {
  name: string;
  protocol: SmartProtocol;
  kind: DeviceKind;
  address: string;
  /** What gave it away, shown under its name ("Shelly web UI"). */
  detail: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ScanOptions {
  fetch?: FetchLike;
  concurrency?: number;
  timeoutMs?: number;
  /** For tests: scan these last octets instead of 1…254. */
  hosts?: number[];
}

/** "192.168.1" or "192.168.1." → "192.168.1"; anything else → null. */
export function parseSubnet(raw: string): string | null {
  const text = String(raw ?? "")
    .trim()
    .replace(/\.+$/, "");
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts.join(".") : null;
}

/**
 * A page's body → the device it belongs to, or null. Markers are the ones each project
 * puts in its own web UI; matching two of them is a false positive the user sees and
 * rejects in the results list, not something that gets saved on its own.
 */
export function classifyLanPage(
  body: string,
  port = 80,
): { protocol: SmartProtocol; detail: string } | null {
  const text = String(body ?? "").toLowerCase();
  if (!text) return null;
  if (port === 8123 && /home\s*assistant/.test(text)) {
    return { protocol: "home_assistant", detail: "Home Assistant" };
  }
  if (/\btasmota\b/.test(text)) return { protocol: "tasmota", detail: "Tasmota web UI" };
  if (/\bshelly\b/.test(text)) return { protocol: "shelly", detail: "Shelly web UI" };
  if (/\besphome\b/.test(text)) return { protocol: "esphome", detail: "ESPHome web UI" };
  if (/\b(philips hue|hue bridge|signify)\b/.test(text)) {
    return { protocol: "hue", detail: "Philips Hue bridge" };
  }
  return null;
}

interface Probe {
  port: number;
  status: number;
  body: string;
}

async function probe(ip: string, port: number, opts: ScanOptions): Promise<Probe | null> {
  const doFetch: FetchLike =
    opts.fetch ?? ((url, init) => resilientFetch(url, init ?? {}, opts.timeoutMs ?? 900));
  // Port 80 stays out of the URL: that is the address a device's own page links use.
  const url = port === 80 ? `http://${ip}/` : `http://${ip}:${port}/`;
  try {
    const res = await doFetch(url, {
      method: "GET",
      headers: { Accept: "text/html,application/json" },
    });
    // A 401 here is Home Assistant's own "API running" answer; read it anyway.
    const body = await res.text();
    return { port, status: res.status, body: body.slice(0, 4000) };
  } catch {
    return null;
  }
}

async function scanHost(ip: string, opts: ScanOptions): Promise<FoundDevice | null> {
  const [web, ha] = await Promise.all([probe(ip, 80, opts), probe(ip, 8123, opts)]);
  const found =
    (ha ? classifyLanPage(ha.body, 8123) : null) ?? (web ? classifyLanPage(web.body, 80) : null);
  if (!found) return null;
  const last = ip.split(".").pop() || ip;
  const name =
    found.protocol === "home_assistant"
      ? "Home Assistant"
      : found.protocol === "hue"
        ? "Hue bridge"
        : `${found.detail.replace(/ (web UI|bridge)$/, "")} ${last}`;
  return {
    name,
    protocol: found.protocol,
    kind: found.protocol === "hue" ? "light" : "switch",
    address: found.protocol === "home_assistant" ? `http://${ip}:8123` : `http://${ip}`,
    detail: found.detail,
  };
}

async function eachLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await run(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Scan one /24 and return what answered. Sorted by address so the list is stable; the
 * scan itself runs `concurrency` hosts at a time (two probes each).
 */
export async function scanLan(subnet: string, opts: ScanOptions = {}): Promise<FoundDevice[]> {
  const prefix = parseSubnet(subnet);
  if (!prefix)
    throw new Error("Enter the first three parts of your Wi-Fi address, e.g. 192.168.1.");
  const hosts = opts.hosts ?? Array.from({ length: 254 }, (_, i) => i + 1);
  const found = await eachLimit(hosts, opts.concurrency ?? 32, (last) =>
    scanHost(`${prefix}.${last}`, opts),
  );
  return found.filter((device): device is FoundDevice => device !== null);
}
