/**
 * The saved smart-home devices, on this phone only (localStorage, like the screen config
 * and the skill library — no account, no cloud).
 *
 * `addDevice` is the single validation point: everything a request URL is built from
 * (address, entity, token, channel) is checked here, so a bad or hostile value can't
 * reach `adapters.plan` later.
 */

import { kindAllowed, normalizeAddress } from "./adapters";
import type {
  DeviceKind,
  DeviceState,
  SmartDevice,
  SmartDeviceRecord,
  SmartProtocol,
} from "./types";

const KEY = "jarvis.android.smarthome.v1";

const PROTOCOLS: readonly SmartProtocol[] = [
  "shelly",
  "tasmota",
  "esphome",
  "hue",
  "home_assistant",
];
const KINDS: readonly DeviceKind[] = ["light", "plug", "switch", "vacuum"];

export interface NewDeviceInput {
  name: string;
  room?: string;
  kind: DeviceKind;
  protocol: SmartProtocol;
  address: string;
  token?: string;
  entity?: string;
  channel?: number;
}

function clean(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadDevices(): SmartDeviceRecord[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is SmartDeviceRecord =>
        Boolean(d) &&
        typeof d === "object" &&
        typeof (d as SmartDevice).id === "string" &&
        typeof (d as SmartDevice).name === "string" &&
        PROTOCOLS.includes((d as SmartDevice).protocol) &&
        KINDS.includes((d as SmartDevice).kind),
    );
  } catch {
    return [];
  }
}

function saveDevices(devices: SmartDeviceRecord[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(KEY, JSON.stringify(devices));
  } catch {
    // Quota: the list still applies to this session.
  }
}

function newId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `dev_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
}

/**
 * Validate and save one device. Throws a user-facing message when something is missing
 * or wrong; the Smart-home settings page shows it next to the form.
 */
export function addDevice(input: NewDeviceInput): SmartDeviceRecord {
  const name = clean(input.name, 40);
  if (!name) throw new Error("Give the device a name, e.g. “Kitchen lamp”.");
  if (!PROTOCOLS.includes(input.protocol)) throw new Error("Pick which system the device speaks.");
  if (!KINDS.includes(input.kind)) throw new Error("Pick what the device is.");
  if (!kindAllowed(input.protocol, input.kind)) {
    throw new Error("That system can't drive this kind of device. Try Home Assistant instead.");
  }
  const address = normalizeAddress(input.address);
  const entity = clean(input.entity, 80);
  const token = clean(input.token, 200);
  const channel = Math.max(0, Math.min(7, Math.round(Number(input.channel) || 0)));

  if ((input.protocol === "hue" || input.protocol === "home_assistant") && !token) {
    throw new Error(
      input.protocol === "hue"
        ? "Philips Hue needs a bridge user key (the Hue API username)."
        : "Home Assistant needs a long-lived access token.",
    );
  }
  if (
    (input.protocol === "hue" ||
      input.protocol === "esphome" ||
      input.protocol === "home_assistant") &&
    !entity
  ) {
    throw new Error(
      input.protocol === "home_assistant"
        ? "Add the entity id, e.g. light.kitchen or vacuum.roborock."
        : input.protocol === "hue"
          ? "Add the Hue light number, e.g. 3."
          : "Add the ESPHome switch name, e.g. relay.",
    );
  }
  if (input.protocol === "home_assistant" && /\s/.test(entity)) {
    throw new Error("The Home Assistant entity id has no spaces — copy it from the entity's page.");
  }

  const devices = loadDevices();
  if (devices.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`You already have a device called “${name}”.`);
  }
  if (
    devices.some(
      (d) =>
        d.address === address &&
        d.protocol === input.protocol &&
        d.entity.toLowerCase() === entity.toLowerCase() &&
        d.channel === channel,
    )
  ) {
    throw new Error("That device is already on the list.");
  }

  const device: SmartDeviceRecord = {
    id: newId(),
    name,
    room: clean(input.room, 40),
    kind: input.kind,
    protocol: input.protocol,
    address,
    token,
    entity,
    channel,
  };
  saveDevices([...devices, device]);
  return device;
}

export function removeDevice(id: string): SmartDeviceRecord[] {
  const next = loadDevices().filter((d) => d.id !== id);
  saveDevices(next);
  return next;
}

/** Keep the state a read-back reported, so "is the lamp on?" is answerable offline. */
export function updateDeviceState(id: string, state: DeviceState): void {
  saveDevices(loadDevices().map((d) => (d.id === id ? { ...d, last: state } : d)));
}

/** A saved device as the model may name it: "Kitchen lamp (kitchen), Light, Shelly". */
export function describeDevice(device: SmartDeviceRecord): string {
  const room = device.room ? ` (${device.room})` : "";
  return `${device.name}${room}`;
}
