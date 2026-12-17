/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commandsRs from "../../../src-tauri/tauri-plugin-phone/src/commands.rs?raw";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { castDiscover, castMedia, castPlay, castStatus, castStop } from "./cast";

/** The JSON keys each phone_command! requires (snake_case → camelCase, as Tauri reads them). */
function requiredKeys(name: string): string[] {
  const m = new RegExp(`phone_command!\\(${name}\\(([^)]*)\\)`).exec(commandsRs);
  if (!m) throw new Error(`no phone_command! for ${name}`);
  return m[1]!
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean)
    .map((a) =>
      a
        .split(":")[0]!
        .trim()
        .replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
    );
}

const TARGET = { host: "192.168.1.40", port: 8009 };

describe("Google Cast on the native bridge", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });
  afterEach(() => Reflect.deleteProperty(globalThis, "window"));

  it("sends exactly the keys Rust requires", async () => {
    invokeMock.mockResolvedValue({ ok: true, summary: "", devices: [] });
    await castDiscover(3000);
    await castPlay(TARGET, {
      receiver: "media",
      url: "https://x.io/a.mp4",
      contentType: "video/mp4",
      videoId: "",
      title: "",
      startS: 1.7,
      kind: "video",
    });
    await castStatus(TARGET);
    await castStop(TARGET);
    await castMedia(TARGET, "pause");
    for (const [cmd, args] of invokeMock.mock.calls as [string, Record<string, unknown>][]) {
      const name = cmd.replace("plugin:phone|", "");
      expect(Object.keys(args).sort(), name).toEqual(requiredKeys(name).sort());
    }
    expect(invokeMock.mock.calls.map((c) => c[0])).toEqual([
      "plugin:phone|cast_discover",
      "plugin:phone|cast_play",
      "plugin:phone|cast_status",
      "plugin:phone|cast_stop",
      "plugin:phone|cast_media",
    ]);
    expect(invokeMock.mock.calls[1]![1]).toMatchObject({ startS: 1 });
  });

  it("keeps a device's words as capped, printable data", async () => {
    invokeMock.mockResolvedValueOnce({
      ok: true,
      summary: "",
      devices: [
        {
          id: "abc",
          name: "TV\u0007\n\u2028" + "x".repeat(100),
          model: "Chromecast",
          host: "192.168.1.40",
          port: 8009,
        },
        { id: "", name: "no id", host: "192.168.1.41" },
      ],
    });
    const r = await castDiscover();
    expect(r.devices).toHaveLength(1);
    expect(r.devices[0]!.name).toBe("TV" + "x".repeat(58));
    invokeMock.mockResolvedValueOnce({
      ok: true,
      verified: "playing",
      title: "A\u0000B",
      summary: "",
    });
    expect(await castStatus(TARGET)).toMatchObject({ ok: true, title: "AB", verified: "playing" });
  });

  it("is never ok when the bridge fails or isn't there", async () => {
    invokeMock.mockRejectedValueOnce(new Error("boom"));
    expect(await castStop(TARGET)).toMatchObject({ ok: false, error: "unreachable" });
    invokeMock.mockResolvedValueOnce({ verified: "playing" });
    expect((await castStatus(TARGET)).ok).toBe(false);
    Reflect.deleteProperty(globalThis, "window");
    expect(await castPlay(TARGET, {} as never)).toMatchObject({
      ok: false,
      error: "not_on_device",
    });
    expect((await castDiscover()).ok).toBe(false);
  });
});
