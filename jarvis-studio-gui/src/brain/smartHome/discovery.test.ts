import { describe, expect, it } from "vitest";
import { classifyLanPage, parseSubnet, scanLan } from "./discovery";

describe("parseSubnet", () => {
  it("takes the first three octets, with or without a trailing dot", () => {
    expect(parseSubnet("192.168.1")).toBe("192.168.1");
    expect(parseSubnet(" 10.0.0. ")).toBe("10.0.0");
  });

  it("refuses anything that isn't one", () => {
    expect(parseSubnet("192.168")).toBeNull();
    expect(parseSubnet("192.168.1.42")).toBeNull();
    expect(parseSubnet("300.1.1")).toBeNull();
    expect(parseSubnet("home")).toBeNull();
  });
});

describe("classifyLanPage", () => {
  it("names the system from its own web UI", () => {
    expect(classifyLanPage("<title>Shelly</title>")?.protocol).toBe("shelly");
    expect(classifyLanPage("<title>Tasmota</title>")?.protocol).toBe("tasmota");
    expect(classifyLanPage("ESPHome web server")?.protocol).toBe("esphome");
    expect(classifyLanPage("Philips Hue bridge")?.protocol).toBe("hue");
  });

  it("only calls Home Assistant on its own port", () => {
    expect(classifyLanPage("Home Assistant", 8123)?.protocol).toBe("home_assistant");
    expect(classifyLanPage("Home Assistant", 80)).toBeNull();
  });

  it("says nothing for a page it doesn't know", () => {
    expect(classifyLanPage("<title>Router</title>")).toBeNull();
    expect(classifyLanPage("")).toBeNull();
  });
});

describe("scanLan", () => {
  it("returns only the addresses that answered, with the right protocol", async () => {
    const fetch = async (url: string) => {
      if (url === "http://10.0.0.2/")
        return new Response("<title>Tasmota</title>", { status: 200 });
      if (url === "http://10.0.0.3:8123/")
        return new Response("<h1>Home Assistant</h1>", { status: 200 });
      throw new Error("connection refused");
    };
    const found = await scanLan("10.0.0", { hosts: [1, 2, 3], fetch });
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      protocol: "tasmota",
      address: "http://10.0.0.2",
      kind: "switch",
    });
    expect(found[1]).toMatchObject({
      protocol: "home_assistant",
      address: "http://10.0.0.3:8123",
    });
  });

  it("refuses a subnet it can't scan", async () => {
    await expect(scanLan("192.168.1.42", { fetch: async () => new Response() })).rejects.toThrow(
      /first three parts/,
    );
  });
});
