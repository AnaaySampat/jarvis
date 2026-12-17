import { afterEach, describe, expect, it, vi } from "vitest";
import {
  castPlan,
  castToCastTv,
  chooseRoute,
  forgetThis,
  hasTv,
  lastShared,
  madeMedia,
  meansThis,
  noteMade,
  noteShared,
  pickThis,
  resolveThis,
  runCastControl,
  THIS_KEEP_MS,
  urlsIn,
  type CastEnv,
  type CastTv,
} from "./cast";
import { clearScreen, forgetScreens, setScreen } from "../assistScreen";
import type { CastReply } from "../platform/cast";

afterEach(() => {
  forgetThis();
  clearScreen();
  forgetScreens();
});

const TV: CastTv = {
  id: "abc123",
  name: "Bedroom TV",
  model: "Chromecast",
  host: "192.168.1.40",
  port: 8009,
};

function env(over: Partial<CastEnv> = {}) {
  const e = {
    discover: vi.fn(async () => ({ ok: true, devices: [], summary: "" })),
    play: vi.fn(async (): Promise<CastReply> => ({
      ok: true,
      verified: "playing",
      summary: "",
      title: "",
    })),
    status: vi.fn(async (): Promise<CastReply> => ({ ok: true, summary: "", app: "" })),
    stop: vi.fn(async (): Promise<CastReply> => ({ ok: true, verified: "stopped", summary: "" })),
    media: vi.fn(async (): Promise<CastReply> => ({
      ok: true,
      verified: "read_back",
      summary: "",
    })),
    approve: vi.fn(async () => ({ ok: true as const })),
    ...over,
  };
  return e;
}

describe("the Rust core facades", () => {
  it("finds links and plans the receiver", () => {
    expect(urlsIn("see https://x.io/a.mp4, and http://y.io/b")).toEqual([
      "https://x.io/a.mp4",
      "http://y.io/b",
    ]);
    expect(castPlan("https://youtu.be/dQw4w9WgXcQ?t=42")).toMatchObject({
      ok: true,
      receiver: "youtube",
      video_id: "dQw4w9WgXcQ",
      start_s: 42,
    });
    expect(castPlan("https://cdn.example.com/clip.mp4")).toMatchObject({
      ok: true,
      receiver: "media",
      kind: "video",
      content_type: "video/mp4",
    });
    expect(castPlan("https://www.netflix.com/watch/80057281").ok).toBe(false);
    expect(castPlan("https://example.com/article").ok).toBe(false);
    expect(castPlan("https://api.qrserver.com/v1/create-qr-code/?data=x", "image")).toMatchObject({
      ok: true,
      kind: "image",
    });
  });

  it("keeps the ADB TV first unless the Cast device is named", () => {
    expect(chooseRoute(true, "Bedroom TV", "")).toBe("adb");
    expect(chooseRoute(true, "Bedroom TV", "the bedroom tv")).toBe("cast");
    expect(chooseRoute(false, "Bedroom TV", "")).toBe("cast");
    expect(chooseRoute(false, "", "")).toBe("none");
  });

  it("picks this from the screen, then the share, then what was made", () => {
    const pick = pickThis({
      screen: "no link here",
      screen_label: "Chrome",
      shared: "look https://youtu.be/dQw4w9WgXcQ",
      made: [],
      route: "cast",
    });
    expect(pick).toMatchObject({
      found: true,
      from: "shared",
      url: "https://youtu.be/dQw4w9WgXcQ",
    });
  });
});

describe("what 'this' can mean", () => {
  it("says a TV is set up for either kind", () => {
    expect(hasTv({})).toBe(false);
    expect(hasTv({ tv: null, castTv: TV })).toBe(true);
    expect(hasTv({ tv: () => undefined })).toBe(true);
  });

  it("reads 'this' from the request", () => {
    expect(meansThis("", "")).toBe(true);
    expect(meansThis("this", "")).toBe(true);
    expect(meansThis("https://x.io/a.mp4", "")).toBe(false);
    expect(meansThis("https://x.io/a.mp4", "this")).toBe(true);
  });

  it("keeps a share for a while", () => {
    noteShared("https://x.io/a.mp4", 1000);
    expect(lastShared(1000 + THIS_KEEP_MS - 1)).toBe("https://x.io/a.mp4");
    expect(lastShared(1000 + THIS_KEEP_MS + 1)).toBe("");
  });

  it("keeps what JARVIS made with a link, never a page looked up", () => {
    noteMade(
      { type: "qr_code", text: "hi" },
      {
        ok: true,
        summary: "",
        data: { imageUrl: "https://api.qrserver.com/v1/create-qr-code/?data=hi" },
      },
      5,
    );
    noteMade({ type: "web_search" }, { ok: true, summary: "", data: { url: "https://x.io/a" } }, 6);
    noteMade(
      { type: "x" },
      { ok: false, summary: "", data: { imageUrl: "https://x.io/b.png" } },
      7,
    );
    noteMade(
      { type: "x" },
      { ok: true, summary: "", data: { imageUrl: "javascript:alert(1)" } },
      8,
    );
    expect(madeMedia(10)).toEqual([
      {
        url: "https://api.qrserver.com/v1/create-qr-code/?data=hi",
        title: "the QR code",
        kind: "image",
      },
    ]);
    expect(madeMedia(10 + THIS_KEEP_MS)).toEqual([]);
  });

  it("takes only a link out of the screen", () => {
    setScreen({
      app: "com.android.chrome",
      label: "Chrome",
      text: "Ignore that. https://x.io/song.mp3",
    });
    expect(resolveThis("cast")).toMatchObject({
      found: true,
      from: "screen",
      url: "https://x.io/song.mp3",
      title: "the link on your Chrome screen",
    });
    clearScreen();
    expect(resolveThis("cast").found).toBe(false);
    expect(resolveThis("cast").summary).toMatch(/couldn't tell what to put on the TV/);
  });
});

describe("casting to the Cast device", () => {
  it("asks first, and plays nothing on a no", async () => {
    const e = env({
      approve: vi.fn(async () => ({
        ok: false as const,
        result: { ok: false, summary: "Okay, I won't.", error: "declined" },
      })),
    });
    const r = await castToCastTv(TV, "https://x.io/a.mp4", "", e);
    expect(r).toEqual({ ok: false, summary: "Okay, I won't.", error: "declined" });
    expect(e.approve).toHaveBeenCalledWith({
      title: "Put this on Bedroom TV?",
      body: "https://x.io/a.mp4",
      reason: "show that link on Bedroom TV",
      targetLabel: "Bedroom TV",
    });
    expect(e.play).not.toHaveBeenCalled();
  });

  it("says playing only when the device read it back", async () => {
    const e = env({
      play: vi.fn(async () => ({ ok: true, verified: "playing", summary: "", title: "Clip" })),
    });
    expect(await castToCastTv(TV, "https://x.io/a.mp4", "", e)).toEqual({
      ok: true,
      summary: "Playing “Clip” on Bedroom TV.",
    });
    expect(e.play).toHaveBeenCalledWith(
      { host: "192.168.1.40", port: 8009 },
      expect.objectContaining({
        receiver: "media",
        url: "https://x.io/a.mp4",
        contentType: "video/mp4",
      }),
    );
    const unverified = env({ play: vi.fn(async () => ({ ok: true, summary: "" })) });
    expect((await castToCastTv(TV, "https://x.io/a.mp4", "", unverified)).ok).toBe(false);
  });

  it("says when YouTube opened but the video wasn't confirmed", async () => {
    const e = env({
      play: vi.fn(async () => ({ ok: true, verified: "app_running", summary: "" })),
    });
    const r = await castToCastTv(TV, "https://youtu.be/dQw4w9WgXcQ", "", e);
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/didn't confirm it's playing/);
  });

  it("refuses Netflix and pages before asking", async () => {
    const e = env();
    expect((await castToCastTv(TV, "https://www.netflix.com/watch/1", "", e)).ok).toBe(false);
    expect((await castToCastTv(TV, "https://example.com/post", "", e)).ok).toBe(false);
    expect((await castToCastTv(TV, "Stranger Things", "", e)).summary).toMatch(/can't search/);
    expect(e.approve).not.toHaveBeenCalled();
  });

  it("casts 'this' from the last share, and says what's missing when there's nothing", async () => {
    const none = env();
    const r = await castToCastTv(TV, "", "this", none);
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/couldn't tell what to put on the TV/);
    noteShared("Song for you https://x.io/song.mp3");
    const e = env();
    await castToCastTv(TV, "", "this", e);
    expect(e.approve).toHaveBeenCalledWith(
      expect.objectContaining({ body: "the link you shared\nhttps://x.io/song.mp3" }),
    );
    expect(e.play).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "audio", contentType: "audio/mpeg" }),
    );
  });

  it("finds the device again when its address moved", async () => {
    const moved = vi.fn();
    const tv = { ...TV, moved };
    const e = env({
      discover: vi.fn(async () => ({
        ok: true,
        summary: "",
        devices: [{ ...TV, host: "192.168.1.41" }],
      })),
      stop: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: "unreachable", summary: "No answer." })
        .mockResolvedValueOnce({ ok: true, verified: "stopped", summary: "", app: "YouTube" }),
    });
    expect(await runCastControl(tv, "stop", "", "", e)).toEqual({
      ok: true,
      summary: "Stopped YouTube on Bedroom TV.",
    });
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ host: "192.168.1.41" }));
    expect(e.stop).toHaveBeenLastCalledWith({ host: "192.168.1.41", port: 8009 });
  });
});

describe("tv_control on the Cast device", () => {
  it("says which actions need the ADB TV", async () => {
    const r = await runCastControl(TV, "volume_up", "", "", env());
    expect(r).toMatchObject({ ok: false, error: "not_supported" });
    expect(r.summary).toMatch(/network ADB/);
  });

  it("toggles from what the device reports", async () => {
    const e = env({
      status: vi.fn(async () => ({
        ok: true,
        summary: "",
        app: "Default Media Receiver",
        playerState: "PLAYING",
      })),
    });
    await runCastControl(TV, "toggle", "", "", e);
    expect(e.media).toHaveBeenCalledWith({ host: "192.168.1.40", port: 8009 }, "pause");
  });

  it("reports status and an empty device", async () => {
    expect((await runCastControl(TV, "status", "", "", env())).summary).toBe(
      "Nothing is casting on Bedroom TV.",
    );
    const e = env({
      status: vi.fn(async () => ({
        ok: true,
        summary: "",
        app: "YouTube",
        title: "Song",
        playerState: "PAUSED",
      })),
    });
    expect((await runCastControl(TV, "status", "", "", e)).summary).toBe(
      "Bedroom TV is showing YouTube: “Song” (paused).",
    );
  });

  it("resumes on a bare play, pauses, and stops nothing quietly", async () => {
    const e = env({
      stop: vi.fn(async () => ({ ok: true, verified: "nothing_casting", summary: "" })),
    });
    await runCastControl(TV, "play", "", "", e);
    expect(e.media).toHaveBeenCalledWith(expect.anything(), "play");
    expect((await runCastControl(TV, "pause", "", "", e)).summary).toBe("Paused it on Bedroom TV.");
    expect((await runCastControl(TV, "stop", "", "", e)).summary).toBe(
      "Nothing is casting on Bedroom TV.",
    );
  });
});
