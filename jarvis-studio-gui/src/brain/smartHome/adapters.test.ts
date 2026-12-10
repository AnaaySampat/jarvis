import { describe, expect, it } from "vitest";
import {
  NeedsStateError,
  UnsupportedActionError,
  isLanHost,
  kindAllowed,
  normalizeAddress,
  parseState,
  plan,
} from "./adapters";
import type { SmartDevice } from "./types";

const device = (patch: Partial<SmartDevice> = {}): SmartDevice => ({
  id: "d1",
  name: "Kitchen lamp",
  room: "kitchen",
  kind: "light",
  protocol: "shelly",
  address: "http://192.168.1.42",
  token: "",
  entity: "",
  channel: 0,
  ...patch,
});

describe("normalizeAddress", () => {
  it("accepts a bare IP, a port and a local name", () => {
    expect(normalizeAddress("192.168.1.42")).toBe("http://192.168.1.42");
    expect(normalizeAddress("192.168.1.42:8123")).toBe("http://192.168.1.42:8123");
    expect(normalizeAddress("http://ha.local:8123/")).toBe("http://ha.local:8123");
    expect(normalizeAddress("https://shelly-kitchen.local")).toBe("https://shelly-kitchen.local");
  });

  it("refuses a public IP, credentials and query strings", () => {
    expect(() => normalizeAddress("8.8.8.8")).toThrow(/own network/);
    expect(() => normalizeAddress("http://user:pass@192.168.1.42")).toThrow(/username/);
    expect(() => normalizeAddress("192.168.1.42/?x=1")).toThrow(/without/);
    expect(() => normalizeAddress("not a host!")).toThrow();
  });

  it("knows which hosts belong to a home LAN", () => {
    for (const host of ["10.0.0.5", "172.20.1.2", "192.168.1.9", "127.0.0.1", "169.254.1.1"])
      expect(isLanHost(host)).toBe(true);
    expect(isLanHost("8.8.8.8")).toBe(false);
    expect(isLanHost("example.com")).toBe(true);
  });
});

describe("plan", () => {
  it("plans Shelly Gen1 first and Gen2 as the fallback", () => {
    const urls = plan(device(), "on").map((r) => r.url);
    expect(urls).toEqual([
      "http://192.168.1.42/relay/0?turn=on",
      "http://192.168.1.42/rpc/Switch.Set?id=0&on=true",
    ]);
  });

  it("uses the relay number it was given", () => {
    expect(plan(device({ protocol: "tasmota", channel: 2 }), "off")[0].url).toBe(
      "http://192.168.1.42/cm?cmnd=Power2%20Off",
    );
  });

  it("posts to ESPHome's switch service", () => {
    const request = plan(device({ protocol: "esphome", entity: "relay" }), "on")[0];
    expect(request.url).toBe("http://192.168.1.42/switch/relay/turn_on");
    expect(request.method).toBe("POST");
  });

  it("puts a Hue light's on state in the JSON body", () => {
    const request = plan(device({ protocol: "hue", token: "user-key", entity: "3" }), "off")[0];
    expect(request.url).toBe("http://192.168.1.42/api/user-key/lights/3/state");
    expect(request.method).toBe("PUT");
    expect(JSON.parse(request.body ?? "{}")).toEqual({ on: false });
  });

  it("needs the Hue light's state for a toggle", () => {
    expect(() => plan(device({ protocol: "hue", token: "k", entity: "3" }), "toggle")).toThrow(
      NeedsStateError,
    );
  });

  it("drives a Home Assistant vacuum through its services", () => {
    const vacuum = device({
      protocol: "home_assistant",
      kind: "vacuum",
      entity: "vacuum.roborock",
      token: "token",
    });
    const dock = plan(vacuum, "dock")[0];
    expect(dock.url).toBe("http://192.168.1.42/api/services/vacuum/return_to_base");
    expect(dock.method).toBe("POST");
    expect(dock.headers?.Authorization).toBe("Bearer token");
    expect(JSON.parse(dock.body ?? "{}")).toEqual({ entity_id: "vacuum.roborock" });
    expect(plan(vacuum, "clean")[0].url).toBe("http://192.168.1.42/api/services/vacuum/start");
  });

  it("says honestly that a vacuum needs Home Assistant", () => {
    expect(() => plan(device({ kind: "vacuum" }), "clean")).toThrow(UnsupportedActionError);
    expect(() => plan(device({ kind: "vacuum" }), "clean")).toThrow(/Home Assistant/);
  });

  it("refuses a protocol/kind pair it can't drive", () => {
    expect(kindAllowed("shelly", "vacuum")).toBe(false);
    expect(kindAllowed("home_assistant", "vacuum")).toBe(true);
    expect(() =>
      plan(device({ protocol: "hue", token: "k", entity: "3", kind: "plug" }), "on"),
    ).not.toThrow(); // Hue can still switch anything wired to it
  });
});

describe("parseState", () => {
  it("reads a Shelly Gen1 relay and a Gen2 switch", () => {
    expect(parseState(device(), JSON.stringify({ relays: [{ ison: true }] }))).toEqual({
      on: true,
    });
    expect(parseState(device(), JSON.stringify({ "switch:0": { output: false } }))).toEqual({
      on: false,
    });
  });

  it("reads Tasmota's POWERn and ESPHome's plain ON/OFF", () => {
    expect(parseState(device({ protocol: "tasmota", channel: 2 }), '{"POWER2":"ON"}')).toEqual({
      on: true,
      state: "on",
    });
    expect(parseState(device({ protocol: "esphome", entity: "relay" }), "OFF")).toEqual({
      on: false,
      state: "off",
    });
  });

  it("reads a Hue light and a Home Assistant vacuum", () => {
    expect(parseState(device({ protocol: "hue" }), '{"state":{"on":true}}')).toEqual({
      on: true,
    });
    expect(
      parseState(
        device({ protocol: "home_assistant", kind: "vacuum", entity: "vacuum.roborock" }),
        '{"state":"docked"}',
      ),
    ).toEqual({ on: false, state: "docked" });
  });

  it("says nothing when the body doesn't", () => {
    expect(parseState(device(), "")).toBeNull();
    expect(parseState(device(), "<html>busy</html>")).toBeNull();
  });
});
