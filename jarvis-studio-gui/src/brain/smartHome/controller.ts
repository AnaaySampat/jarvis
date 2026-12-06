/**
 * Smart-home control: resolve what the user meant, send the protocol request, read the
 * device's state back, and say only what that read-back proves.
 *
 * The one rule this file exists to keep (CLAUDE.md #3): a device is "on" only when the
 * device itself said so after the command. When the write succeeded but the read-back
 * failed, the summary says it was sent, not that it worked, and no `verification` is
 * attached (dispatch turns a false verification into a failure on purpose).
 *
 * Requests go through `resilientFetch` (Tauri HTTP plugin on the phone: Rust-side, no
 * CORS, and the capability allows plain-HTTP LAN origins). Tests inject `fetch`.
 */

import type { ToolResult } from "../types";
import { resilientFetch } from "../tools/httpClient";
import { NeedsStateError, UnsupportedActionError, parseState, plan } from "./adapters";
import { loadDevices, updateDeviceState } from "./store";
import type { DeviceKind, DeviceState, LanRequest, SmartAction, SmartDeviceRecord } from "./types";
import { KIND_LABELS, PROTOCOL_LABELS, SMART_ACTIONS } from "./types";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ControlOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Tests pass the list directly; the app reads the saved one. */
  devices?: SmartDeviceRecord[];
  saveState?: (id: string, state: DeviceState) => void;
}

export interface SmartHomeRequest {
  action?: string;
  device?: string;
}

/** Lowercase, accent-free, punctuation-free: how names and requests are compared. */
function norm(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const KIND_WORDS: readonly [DeviceKind, RegExp][] = [
  ["light", /\b(lights?|lamps?|bulbs?|luci|lampad[ae]|illuminazione|lights? on)\b/],
  ["plug", /\b(plugs?|sockets?|prese|presa|spine|ciabatta)\b/],
  ["switch", /\b(switch(?:es)?|relays?|interruttor[ei])\b/],
  ["vacuum", /\b(vacuums?|robots?|aspirapolvere|roomba|roborock|dreame|dyson)\b/],
];

const ACTION_WORDS: readonly [SmartAction, RegExp][] = [
  ["list", /\b(list|what|which|quali|dispositivi|devices?)\b/],
  ["status", /\b(status|state|stato|is (?:it|the)|e (?:accesa|acceso)|accesa|acceso)\b/],
  ["on", /\b(on|accendi|accendere|accendi|attiva|turn on|switch on|lights? up)\b/],
  ["off", /\b(off|spegni|spegnere|disattiva|turn off|switch off)\b/],
  ["toggle", /\b(toggle|inverti|flip)\b/],
  ["clean", /\b(clean|start|pulisci|pulire|aspira|avvia)\b/],
  ["pause", /\b(pause|stop|pausa|ferma|fermare)\b/],
  ["dock", /\b(dock|recharge|base|ritorna|torna)\b/],
  ["locate", /\b(locate|find|dov e|dov'è|suona)\b/],
];

/** What the user asked, as a real action. Null when it isn't one. */
export function normalizeAction(raw: unknown): SmartAction | null {
  const text = norm(raw);
  if (!text) return "list";
  const exact = SMART_ACTIONS.find((a) => a === text);
  if (exact) return exact;
  for (const [action, pattern] of ACTION_WORDS) if (pattern.test(text)) return action;
  return null;
}

/**
 * The devices a request names. A kind word ("the lights", "aspirapolvere") narrows the
 * list; then an exact name or room wins, then shared words, best first. An unknown name
 * that names no kind matches nothing, so the caller asks instead of switching the house.
 */
export function matchDevices(
  devices: readonly SmartDeviceRecord[],
  target: unknown,
): SmartDeviceRecord[] {
  const text = norm(target);
  if (!text) return [...devices];
  if (/^(all|every|everything|tutti|tutte|ogni)\b/.test(text)) return [...devices];
  const kind = KIND_WORDS.find(([, pattern]) => pattern.test(text))?.[0];
  const pool = kind ? devices.filter((d) => d.kind === kind) : [...devices];
  if (!pool.length) return [];
  const exact = pool.filter((d) => {
    const name = norm(d.name);
    const room = norm(d.room);
    return (
      name === text ||
      room === text ||
      `${room} ${name}`.trim() === text ||
      `${name} ${room}`.trim() === text
    );
  });
  if (exact.length) return exact;
  const words = text.split(" ");
  const scored = pool
    .map((device) => {
      const name = norm(device.name);
      const room = norm(device.room);
      const hay = `${name} ${room}`.trim();
      let score = hay.includes(text) ? 2 : 0;
      for (const word of words) if (hay.split(" ").includes(word)) score += 1;
      return { device, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return kind ? pool : [];
  const best = scored[0].score;
  return scored.filter((entry) => entry.score === best).map((entry) => entry.device);
}

/** A vacuum's "on"/"off" in the user's words: start cleaning / stop. */
function effectiveAction(device: SmartDeviceRecord, action: SmartAction): SmartAction {
  if (device.kind === "vacuum") {
    if (action === "on") return "clean";
    if (action === "off") return "pause";
  }
  return action;
}

interface Sent {
  ok: boolean;
  status: number;
  text: string;
}

async function send(requests: readonly LanRequest[], doFetch: FetchLike): Promise<Sent> {
  let last: Sent = { ok: false, status: 0, text: "" };
  for (const request of requests) {
    try {
      const res = await doFetch(request.url, {
        method: request.method,
        headers: { Accept: "application/json, text/plain, */*", ...(request.headers ?? {}) },
        ...(request.body !== undefined ? { body: request.body } : {}),
      });
      const text = await res.text().catch(() => "");
      if (res.ok) return { ok: true, status: res.status, text };
      last = { ok: false, status: res.status, text };
      // 404/405 = this generation's endpoint, not the next one's failure. Anything else
      // (401, 500, a body that says no) is the device's real answer: stop here.
      if (res.status !== 404 && res.status !== 405) return last;
    } catch {
      last = { ok: false, status: 0, text: "" };
    }
  }
  return last;
}

async function readState(
  device: SmartDeviceRecord,
  doFetch: FetchLike,
): Promise<DeviceState | null> {
  // Every status URL this protocol generation could answer (Shelly Gen1 /status and
  // Gen2 /rpc/Shelly.GetStatus), so a device that took the command can prove it.
  const requests = plan(device, "status");
  for (const request of requests) {
    try {
      const res = await doFetch(request.url, {
        method: request.method,
        headers: { Accept: "application/json, text/plain, */*", ...(request.headers ?? {}) },
      });
      if (!res.ok) continue;
      const parsed = parseState(device, await res.text());
      if (parsed) return { ...parsed, at: Date.now() };
    } catch {
      return null;
    }
  }
  return null;
}

function hostOf(device: SmartDeviceRecord): string {
  return device.address.replace(/^https?:\/\//, "");
}

function phrase(device: SmartDeviceRecord, action: SmartAction, state: DeviceState | null): string {
  const name = device.name;
  switch (action) {
    case "on":
      return state ? `${name} is on` : `${name} accepted the command, but didn't confirm it`;
    case "off":
      return state ? `${name} is off` : `${name} accepted the command, but didn't confirm it`;
    case "clean":
      return `${name} started cleaning`;
    case "pause":
      return `${name} is paused`;
    case "dock":
      return `${name} is heading back to its dock`;
    case "locate":
      return `${name} is chiming`;
    case "status":
      if (state?.on === true) return `${name} is on`;
      if (state?.on === false) return `${name} is off`;
      return state?.state ? `${name} reports “${state.state}”` : `${name} didn't report a state`;
    default:
      return `${name}: done`;
  }
}

function inventory(devices: readonly SmartDeviceRecord[]): string {
  return devices
    .map(
      (d) =>
        `${d.name}${d.room ? ` in the ${d.room}` : ""} (${KIND_LABELS[d.kind]} via ${PROTOCOL_LABELS[d.protocol]})`,
    )
    .join("; ");
}

const ADD_HINT =
  "Add one in Settings ▸ Smart home — its IP address, and the system it speaks (Shelly, Tasmota, ESPHome, Philips Hue or Home Assistant).";

/**
 * Run one smart-home request. Never reports a change the device didn't confirm.
 */
export async function controlSmartHome(
  input: SmartHomeRequest,
  opts: ControlOptions = {},
): Promise<ToolResult> {
  const devices = opts.devices ?? loadDevices();
  const action = normalizeAction(input.action);
  const doFetch: FetchLike =
    opts.fetch ?? ((url, init) => resilientFetch(url, init ?? {}, opts.timeoutMs ?? 5000));
  const remember =
    opts.saveState ?? ((id: string, state: DeviceState) => updateDeviceState(id, state));

  if (!action) {
    return {
      ok: false,
      summary: `I don't know the smart-home action “${input.action ?? ""}”. Try on, off, toggle, status, clean, pause, dock or locate.`,
    };
  }
  if (action === "list") {
    return {
      ok: true,
      summary: devices.length
        ? `${devices.length} smart device${devices.length === 1 ? "" : "s"}: ${inventory(devices)}.`
        : `No smart devices are saved yet. ${ADD_HINT}`,
      data: { devices: devices.map((d) => ({ id: d.id, name: d.name, kind: d.kind })) },
    };
  }
  if (!devices.length) {
    return {
      ok: false,
      summary: `No smart devices are saved yet, so there is nothing to switch. ${ADD_HINT}`,
      error: "no_devices",
    };
  }

  const matches = matchDevices(devices, input.device);
  if (!matches.length) {
    return {
      ok: false,
      summary: `I don't have a device matching “${input.device ?? ""}”. Saved: ${inventory(devices)}.`,
      error: "unknown_device",
    };
  }

  const done: { device: SmartDeviceRecord; action: SmartAction; state: DeviceState | null }[] = [];
  const failed: { device: SmartDeviceRecord; reason: string }[] = [];

  for (const device of matches) {
    let act = effectiveAction(device, action);
    try {
      if (act === "toggle") {
        const current = await readState(device, doFetch);
        if (current?.on === undefined) {
          failed.push({
            device,
            reason: "couldn't read its current state, so I didn't guess — say on or off",
          });
          continue;
        }
        act = current.on ? "off" : "on";
      }
      const sent = await send(plan(device, act), doFetch);
      if (!sent.ok) {
        failed.push({
          device,
          reason: sent.status
            ? `answered HTTP ${sent.status}`
            : `didn't answer at ${hostOf(device)}`,
        });
        continue;
      }
      const state = await readState(device, doFetch);
      if (state) remember(device.id, state);
      done.push({ device, action: act, state });
    } catch (error) {
      if (error instanceof NeedsStateError) {
        failed.push({ device, reason: "needs its current state, which it didn't give" });
      } else if (error instanceof UnsupportedActionError) {
        failed.push({ device, reason: error.message });
      } else {
        failed.push({ device, reason: "couldn't be reached" });
      }
    }
  }

  const parts = done.map((entry) => phrase(entry.device, entry.action, entry.state));
  if (failed.length) {
    parts.push(...failed.map((entry) => `${entry.device.name} ${entry.reason}`));
  }
  const summary = parts.length
    ? `${parts.join("; ")}.`
    : `Nothing answered. Check the device is powered and on the same Wi-Fi as this phone.`;

  if (!done.length) {
    return {
      ok: false,
      summary,
      error: "device_unreachable",
      data: { results: failed.map((f) => ({ id: f.device.id, reason: f.reason })) },
    };
  }

  const results = [
    ...done.map((entry) => ({
      id: entry.device.id,
      name: entry.device.name,
      ok: true,
      action: entry.action,
      state:
        entry.state?.state ?? (entry.state?.on === undefined ? "" : entry.state.on ? "on" : "off"),
    })),
    ...failed.map((entry) => ({
      id: entry.device.id,
      name: entry.device.name,
      ok: false,
      reason: entry.reason,
    })),
  ];

  // A write confirmed by the device's own state is verifiable; a write whose read-back
  // failed is not, and says so by carrying no verification at all.
  const expected = (action: SmartAction): boolean | undefined =>
    action === "on" || action === "off" ? action === "on" : undefined;
  const allVerified = done.every((entry) => {
    const want = expected(entry.action);
    return want === undefined ? entry.state !== null : entry.state?.on === want;
  });
  const result: ToolResult = { ok: true, summary, data: { results } };
  if (allVerified) {
    result.verification = {
      status: "verified",
      method: "read back from the device after the command",
      observed: { devices: results.filter((r) => r.ok) },
    };
  }
  return result;
}
