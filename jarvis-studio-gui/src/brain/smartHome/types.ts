/**
 * The vocabulary of local smart-home control: what a saved device is, which protocols
 * this build speaks, and the one HTTP request shape every adapter lowers to.
 *
 * Deliberately LAN-only and dependency-free. The brain runs inside the Android WebView,
 * so requests leave through `platform/httpClient.resilientFetch` (the Tauri HTTP plugin,
 * Rust-side: no CORS) rather than a vendor cloud SDK. Nothing here talks to the internet.
 */

/** Protocols with a documented, unauthenticated-or-token HTTP API on the device itself. */
export type SmartProtocol = "shelly" | "tasmota" | "esphome" | "hue" | "home_assistant";

/** What the user thinks of it as; also picks the Home Assistant service domain. */
export type DeviceKind = "light" | "plug" | "switch" | "vacuum";

/** Actions the tool advertises. `list` needs no device. */
export type SmartAction =
  "list" | "status" | "on" | "off" | "toggle" | "clean" | "pause" | "dock" | "locate";

export const SMART_ACTIONS: readonly SmartAction[] = [
  "list",
  "status",
  "on",
  "off",
  "toggle",
  "clean",
  "pause",
  "dock",
  "locate",
];

/** One device the user added (or discovery found and they confirmed). */
export interface SmartDevice {
  id: string;
  name: string;
  /** Free text: "kitchen", "living room". Used for matching ("the kitchen light"). */
  room: string;
  kind: DeviceKind;
  protocol: SmartProtocol;
  /** Origin with an optional base path, e.g. http://192.168.1.42 or http://ha.local:8123 */
  address: string;
  /** Home Assistant long-lived token, or the Hue bridge's user key. */
  token: string;
  /** HA entity id (light.kitchen), Hue light id (3), or ESPHome switch name. */
  entity: string;
  /** Shelly/Tasmota relay index: 0 is the first. */
  channel: number;
}

/** The state most recently read back from a device, kept for "is it on?" without a call. */
export interface DeviceState {
  on?: boolean;
  /** A vacuum's own word: cleaning, docked, paused, returning… */
  state?: string;
  at: number;
}

export interface SmartDeviceRecord extends SmartDevice {
  last?: DeviceState;
}

/** One request a protocol adapter plans; the controller sends them in order. */
export interface LanRequest {
  url: string;
  method: "GET" | "POST" | "PUT";
  headers?: Record<string, string>;
  body?: string;
}

export const PROTOCOL_LABELS: Record<SmartProtocol, string> = {
  shelly: "Shelly",
  tasmota: "Tasmota",
  esphome: "ESPHome",
  hue: "Philips Hue",
  home_assistant: "Home Assistant",
};

export const KIND_LABELS: Record<DeviceKind, string> = {
  light: "Light",
  plug: "Plug",
  switch: "Switch",
  vacuum: "Robot vacuum",
};

/** Which protocols can drive which kind. Home Assistant covers every kind it integrates. */
export const PROTOCOL_KINDS: Record<SmartProtocol, readonly DeviceKind[]> = {
  shelly: ["light", "plug", "switch"],
  tasmota: ["light", "plug", "switch"],
  esphome: ["light", "plug", "switch"],
  hue: ["light"],
  home_assistant: ["light", "plug", "switch", "vacuum"],
};
