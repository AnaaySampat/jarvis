import { beforeEach, describe, expect, it } from "vitest";
import { addDevice, loadDevices, removeDevice, updateDeviceState } from "./store";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage() as unknown as Storage,
    configurable: true,
  });
});

const base = {
  name: "Kitchen lamp",
  room: "kitchen",
  kind: "light" as const,
  protocol: "shelly" as const,
  address: "192.168.1.42",
};

describe("smart-home store", () => {
  it("adds a device with a normalized address", () => {
    const saved = addDevice(base);
    expect(saved.address).toBe("http://192.168.1.42");
    expect(saved.channel).toBe(0);
    expect(loadDevices()).toHaveLength(1);
  });

  it("does not add the same device twice", () => {
    addDevice(base);
    expect(() => addDevice({ ...base, name: "Other lamp" })).toThrow(/already on the list/);
    expect(() => addDevice(base)).toThrow(/already/);
  });

  it("refuses a public address and a wrong protocol/kind pair", () => {
    expect(() => addDevice({ ...base, address: "8.8.8.8" })).toThrow(/own network/);
    expect(() => addDevice({ ...base, kind: "vacuum" })).toThrow(/Home Assistant/);
  });

  it("requires what each system needs to be addressed", () => {
    expect(() =>
      addDevice({ ...base, protocol: "home_assistant", entity: "light.kitchen" }),
    ).toThrow(/token/);
    expect(() => addDevice({ ...base, protocol: "esphome", entity: "" })).toThrow(/switch name/);
    expect(() => addDevice({ ...base, protocol: "hue", token: "key", entity: "" })).toThrow(
      /Hue light number/,
    );
  });

  it("keeps a read-back state and removes a device", () => {
    const saved = addDevice(base);
    updateDeviceState(saved.id, { on: true, at: 1 });
    expect(loadDevices()[0].last).toEqual({ on: true, at: 1 });
    removeDevice(saved.id);
    expect(loadDevices()).toEqual([]);
  });

  it("ignores a corrupt stored list", () => {
    localStorage.setItem("jarvis.android.smarthome.v1", "{not json");
    expect(loadDevices()).toEqual([]);
  });
});
