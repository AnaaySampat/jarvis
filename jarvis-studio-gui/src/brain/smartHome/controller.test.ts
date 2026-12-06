import { describe, expect, it } from "vitest";
import { controlSmartHome, matchDevices, normalizeAction } from "./controller";
import type { SmartDeviceRecord } from "./types";

const lamp = (patch: Partial<SmartDeviceRecord> = {}): SmartDeviceRecord => ({
  id: "lamp",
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

const vacuum = (patch: Partial<SmartDeviceRecord> = {}): SmartDeviceRecord => ({
  id: "robo",
  name: "Roborock",
  room: "",
  kind: "vacuum",
  protocol: "home_assistant",
  address: "http://192.168.1.10:8123",
  token: "token",
  entity: "vacuum.roborock",
  channel: 0,
  ...patch,
});

const noState = () => undefined;

describe("normalizeAction", () => {
  it("takes the tool's own verbs", () => {
    for (const action of ["on", "off", "toggle", "status", "clean", "pause", "dock", "locate"])
      expect(normalizeAction(action)).toBe(action);
  });

  it("understands the user's words, in English and Italian", () => {
    expect(normalizeAction("turn on")).toBe("on");
    expect(normalizeAction("spegni")).toBe("off");
    expect(normalizeAction("accendi la lampada")).toBe("on");
    expect(normalizeAction("status")).toBe("status");
    expect(normalizeAction("is it on?")).toBe("status");
    expect(normalizeAction("what devices do I have")).toBe("list");
    expect(normalizeAction("warp speed")).toBeNull();
  });
});

describe("matchDevices", () => {
  const devices = [
    lamp(),
    lamp({ id: "plug", name: "Desk plug", room: "study", kind: "plug" }),
    vacuum(),
  ];

  it("matches a saved name, a room and a kind", () => {
    expect(matchDevices(devices, "kitchen lamp").map((d) => d.id)).toEqual(["lamp"]);
    expect(matchDevices(devices, "kitchen").map((d) => d.id)).toEqual(["lamp"]);
    expect(matchDevices(devices, "the lights").map((d) => d.id)).toEqual(["lamp"]);
    expect(matchDevices(devices, "aspirapolvere").map((d) => d.id)).toEqual(["robo"]);
    expect(matchDevices(devices, "all")).toHaveLength(3);
  });

  it("matches nothing for an unknown name, so the caller can ask", () => {
    expect(matchDevices(devices, "garage fan")).toEqual([]);
  });
});

describe("controlSmartHome", () => {
  it("switches a light on and verifies it from the device's own state", async () => {
    const calls: string[] = [];
    const fetch = async (url: string) => {
      calls.push(url);
      if (url.includes("/relay/0?turn=on")) return new Response("{}", { status: 200 });
      if (url.endsWith("/status"))
        return new Response(JSON.stringify({ relays: [{ ison: true }] }), { status: 200 });
      return new Response("no", { status: 404 });
    };
    const result = await controlSmartHome(
      { action: "on", device: "kitchen lamp" },
      { devices: [lamp()], fetch, saveState: noState },
    );
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("Kitchen lamp is on.");
    expect(result.verification?.status).toBe("verified");
    expect(calls[0]).toBe("http://192.168.1.42/relay/0?turn=on");
  });

  it("reads the light before toggling, then sets the opposite state", async () => {
    const calls: string[] = [];
    let state = false;
    const fetch = async (url: string) => {
      calls.push(url);
      if (url.endsWith("/status"))
        return new Response(JSON.stringify({ relays: [{ ison: state }] }), { status: 200 });
      if (url.includes("turn=")) {
        state = url.includes("turn=on");
        return new Response("{}", { status: 200 });
      }
      return new Response("no", { status: 404 });
    };
    const result = await controlSmartHome(
      { action: "toggle", device: "kitchen lamp" },
      { devices: [lamp()], fetch, saveState: noState },
    );
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("Kitchen lamp is on.");
    expect(calls[0].endsWith("/status")).toBe(true);
    expect(calls[1]).toContain("turn=on");
  });

  it("reports a device that did not answer without pretending it worked", async () => {
    const fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const result = await controlSmartHome(
      { action: "on", device: "kitchen lamp" },
      { devices: [lamp()], fetch, saveState: noState },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe("device_unreachable");
    expect(result.summary).toContain("didn't answer at 192.168.1.42");
  });

  it("says what the device answered when it refuses", async () => {
    const fetch = async () => new Response("denied", { status: 401 });
    const result = await controlSmartHome(
      { action: "on", device: "kitchen lamp" },
      { devices: [lamp()], fetch, saveState: noState },
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toContain("HTTP 401");
  });

  it("answers a status question from the device", async () => {
    const fetch = async () =>
      new Response(JSON.stringify({ relays: [{ ison: false }] }), { status: 200 });
    const result = await controlSmartHome(
      { action: "status", device: "kitchen lamp" },
      { devices: [lamp()], fetch, saveState: noState },
    );
    expect(result.summary).toBe("Kitchen lamp is off.");
  });

  it("lists the saved devices and explains an empty list", async () => {
    const empty = await controlSmartHome(
      { action: "list" },
      { devices: [], fetch: async () => new Response() },
    );
    expect(empty.ok).toBe(true);
    expect(empty.summary).toContain("Settings ▸ Smart home");

    const listed = await controlSmartHome(
      { action: "list" },
      { devices: [lamp(), vacuum()], fetch: async () => new Response() },
    );
    expect(listed.summary).toContain("Kitchen lamp");
    expect(listed.summary).toContain("Roborock");
  });

  it("asks instead of guessing an unknown device", async () => {
    const result = await controlSmartHome(
      { action: "on", device: "garage fan" },
      { devices: [lamp()], fetch: async () => new Response() },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe("unknown_device");
    expect(result.summary).toContain("Kitchen lamp");
  });

  it("starts a vacuum through Home Assistant", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/api/services/vacuum/start")) return new Response("{}", { status: 200 });
      if (url.includes("/api/states/"))
        return new Response(JSON.stringify({ state: "cleaning" }), { status: 200 });
      return new Response("no", { status: 404 });
    };
    const result = await controlSmartHome(
      { action: "clean", device: "roborock" },
      { devices: [vacuum()], fetch, saveState: noState },
    );
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("Roborock started cleaning.");
    expect(calls[0].url).toBe("http://192.168.1.10:8123/api/services/vacuum/start");
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer token");
  });
});
