/**
 * Protocol adapters: a saved device + an action → the HTTP request(s) that would do it,
 * and the read-back that proves it. Pure functions, so the URLs and the parsers are
 * unit-tested without a phone or a device (adapters.test.ts).
 *
 * Every protocol here has a documented local API:
 *   Shelly     GET /relay/<n>?turn=on|off|toggle        (Gen1)
 *              GET /rpc/Switch.Set?id=<n>&on=true|false (Gen2)
 *   Tasmota    GET /cm?cmnd=Power%20On|Off|Toggle
 *   ESPHome    POST /switch/<name>/turn_on|turn_off|toggle
 *   Hue        PUT /api/<user>/lights/<id>/state {"on":true}
 *   HA         POST /api/services/<domain>/<service> {"entity_id": …} + Bearer token
 *
 * Robot vacuums are the one gap: Roborock, Dreame and iRobot speak encrypted or
 * cloud-bound protocols, so a vacuum is driven through Home Assistant, which already
 * knows how to talk to it. Saying so beats pretending a local call exists.
 */

import type {
  DeviceKind,
  DeviceState,
  LanRequest,
  SmartAction,
  SmartDevice,
  SmartProtocol,
} from "./types";
import { PROTOCOL_KINDS, PROTOCOL_LABELS } from "./types";

/** The action needs a state read first (Hue has no toggle service). */
export class NeedsStateError extends Error {}

/** The device/protocol pair cannot do this at all. */
export class UnsupportedActionError extends Error {}

const req = (
  url: string,
  method: LanRequest["method"] = "GET",
  body?: string,
  headers?: Record<string, string>,
): LanRequest => ({
  url,
  method,
  ...(body !== undefined ? { body } : {}),
  ...(headers ? { headers } : {}),
});

const JSON_HEADERS = { "Content-Type": "application/json" };

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 10/8, 172.16/12, 192.168/16, loopback and link-local: the ranges a home LAN uses. */
function isPrivateV4(host: string): boolean {
  const m = V4.exec(host);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return false;
  const [a, b] = octets;
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

/**
 * Is this host on the user's own network? Public IP literals are refused: a saved device
 * must never turn JARVIS into a client for an address on the internet. Hostnames are
 * allowed as typed (routers use `fritz.box`, `home.arpa`, `*.local`, a bare name…), and
 * only the person adding a device chooses one.
 */
export function isLanHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (V4.test(h)) return isPrivateV4(h);
  if (h.includes(":")) return true; // IPv6 literal: loopback/link-local/lan
  return true;
}

/**
 * "192.168.1.42" / "192.168.1.42:8123" / "http://ha.local:8123/" → a base URL with no
 * trailing slash, no credentials, no query. Throws a user-facing message otherwise.
 */
export function normalizeAddress(raw: string): string {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("Add the device's IP address or hostname.");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error("That isn't an address I can use. Try 192.168.1.42 or shelly-kitchen.local.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Smart-home devices are reached over http or https.");
  }
  if (url.username || url.password) {
    throw new Error("Leave the username and password out of the address.");
  }
  if (url.search || url.hash) {
    throw new Error("Use just the device's address, without ? or #.");
  }
  if (!isLanHost(url.hostname)) {
    throw new Error(
      "Only devices on your own network (a private IP or a local name) can be added.",
    );
  }
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

export function kindAllowed(protocol: SmartProtocol, kind: DeviceKind): boolean {
  return PROTOCOL_KINDS[protocol].includes(kind);
}

function unsupported(device: SmartDevice, action: SmartAction): never {
  if (device.kind === "vacuum") {
    throw new UnsupportedActionError(
      `A robot vacuum is controlled through Home Assistant, not ${PROTOCOL_LABELS[device.protocol]}. ` +
        "Add it in Home Assistant, then connect Home Assistant here.",
    );
  }
  throw new UnsupportedActionError(
    `${PROTOCOL_LABELS[device.protocol]} can't do “${action}”. Add the device through Home Assistant for that.`,
  );
}

function shelly(device: SmartDevice, action: SmartAction): LanRequest[] {
  const ch = device.channel;
  switch (action) {
    case "on":
    case "off":
      return [
        req(`${device.address}/relay/${ch}?turn=${action}`),
        req(`${device.address}/rpc/Switch.Set?id=${ch}&on=${action === "on"}`),
      ];
    case "toggle":
      return [
        req(`${device.address}/relay/${ch}?turn=toggle`),
        req(`${device.address}/rpc/Switch.Toggle?id=${ch}`),
      ];
    case "status":
      return [req(`${device.address}/status`), req(`${device.address}/rpc/Shelly.GetStatus`)];
    default:
      return unsupported(device, action);
  }
}

function tasmota(device: SmartDevice, action: SmartAction): LanRequest[] {
  const power = device.channel > 0 ? `Power${device.channel}` : "Power";
  switch (action) {
    case "on":
      return [req(`${device.address}/cm?cmnd=${power}%20On`)];
    case "off":
      return [req(`${device.address}/cm?cmnd=${power}%20Off`)];
    case "toggle":
      return [req(`${device.address}/cm?cmnd=${power}%20Toggle`)];
    case "status":
      return [req(`${device.address}/cm?cmnd=${power}`)];
    default:
      return unsupported(device, action);
  }
}

function esphome(device: SmartDevice, action: SmartAction): LanRequest[] {
  const name = encodeURIComponent(device.entity);
  switch (action) {
    case "on":
      return [req(`${device.address}/switch/${name}/turn_on`, "POST")];
    case "off":
      return [req(`${device.address}/switch/${name}/turn_off`, "POST")];
    case "toggle":
      return [req(`${device.address}/switch/${name}/toggle`, "POST")];
    case "status":
      return [req(`${device.address}/switch/${name}`)];
    default:
      return unsupported(device, action);
  }
}

function hue(device: SmartDevice, action: SmartAction): LanRequest[] {
  const user = encodeURIComponent(device.token);
  const id = encodeURIComponent(device.entity);
  switch (action) {
    case "on":
    case "off":
      return [
        req(
          `${device.address}/api/${user}/lights/${id}/state`,
          "PUT",
          JSON.stringify({ on: action === "on" }),
          {
            ...JSON_HEADERS,
          },
        ),
      ];
    case "toggle":
      // Hue has no toggle endpoint: the controller reads the light first.
      throw new NeedsStateError("Hue needs the light's current state first.");
    case "status":
      return [req(`${device.address}/api/${user}/lights/${id}`)];
    default:
      return unsupported(device, action);
  }
}

function homeAssistant(device: SmartDevice, action: SmartAction): LanRequest[] {
  const auth = { ...JSON_HEADERS, Authorization: `Bearer ${device.token}` };
  const entity = encodeURIComponent(device.entity);
  if (action === "status") {
    return [req(`${device.address}/api/states/${entity}`, "GET", undefined, auth)];
  }
  const domain = device.kind === "vacuum" ? "vacuum" : device.kind === "light" ? "light" : "switch";
  const service: Record<string, string> = {
    on: "turn_on",
    off: "turn_off",
    toggle: "toggle",
    clean: "start",
    pause: "stop",
    dock: "return_to_base",
    locate: "locate",
  };
  if (device.kind !== "vacuum" && ["clean", "pause", "dock", "locate"].includes(action)) {
    return unsupported(device, action);
  }
  const name = service[action];
  if (!name) return unsupported(device, action);
  return [
    req(
      `${device.address}/api/services/${domain}/${name}`,
      "POST",
      JSON.stringify({ entity_id: device.entity }),
      auth,
    ),
  ];
}

/** The request(s) that perform `action`, best first (Gen1 then Gen2, etc.). */
export function plan(device: SmartDevice, action: SmartAction): LanRequest[] {
  switch (device.protocol) {
    case "shelly":
      return shelly(device, action);
    case "tasmota":
      return tasmota(device, action);
    case "esphome":
      return esphome(device, action);
    case "hue":
      return hue(device, action);
    case "home_assistant":
      return homeAssistant(device, action);
  }
}

/** The request that reads the device's current state, or null when the protocol can't. */
export function stateRequest(device: SmartDevice): LanRequest | null {
  try {
    return plan(device, "status")[0] ?? null;
  } catch {
    return null;
  }
}

/** A parsed read-back. `on` is known when the device told us; `state` is its own word. */
export type ParsedState = Omit<DeviceState, "at">;

interface JsonObject {
  [key: string]: unknown;
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" ? (value as JsonObject) : null;
}

/** The device's answer, as state. Null when the body doesn't say. */
export function parseState(device: SmartDevice, text: string): ParsedState | null {
  const body = String(text ?? "").trim();
  if (!body) return null;
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    json = null;
  }
  const obj = asObject(json);
  switch (device.protocol) {
    case "shelly": {
      const relays = Array.isArray(obj?.relays) ? obj.relays : null;
      if (relays) {
        const relay = asObject(relays[device.channel] ?? relays[0]);
        if (typeof relay?.ison === "boolean") return { on: relay.ison };
      }
      const sw =
        asObject(obj?.[`switch:${device.channel}`]) ??
        asObject(asObject(obj?.switch)?.[device.channel]) ??
        asObject(obj?.["switch:0"]);
      if (sw && typeof sw.output === "boolean") return { on: sw.output };
      if (typeof obj?.ison === "boolean") return { on: obj.ison };
      return null;
    }
    case "tasmota": {
      const key = device.channel > 0 ? `POWER${device.channel}` : "POWER";
      const value = obj?.[key] ?? obj?.POWER;
      if (typeof value !== "string") return null;
      return { on: /^on$/i.test(value), state: value.toLowerCase() };
    }
    case "esphome": {
      if (/^(on|off)$/i.test(body)) return { on: /^on$/i.test(body), state: body.toLowerCase() };
      return null;
    }
    case "hue": {
      const on = asObject(obj?.state)?.on;
      return typeof on === "boolean" ? { on } : null;
    }
    case "home_assistant": {
      const state = typeof obj?.state === "string" ? obj.state.toLowerCase() : "";
      if (!state) return null;
      const on = ["on", "open", "playing", "cleaning", "cleaning_up"];
      const off = ["off", "closed", "idle", "docked", "paused", "standby", "charging"];
      if (on.includes(state)) return { on: true, state };
      if (off.includes(state)) return { on: false, state };
      return { state };
    }
  }
}

/** Which of the advertised actions this saved device can actually run. */
export function actionsFor(device: SmartDevice): SmartAction[] {
  if (device.kind === "vacuum") {
    return device.protocol === "home_assistant"
      ? ["status", "clean", "pause", "dock", "locate"]
      : [];
  }
  return ["status", "on", "off", "toggle"];
}
