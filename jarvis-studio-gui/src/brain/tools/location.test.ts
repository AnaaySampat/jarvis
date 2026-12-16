import { beforeEach, expect, it, vi } from "vitest";

const { getJson } = vi.hoisted(() => ({ getJson: vi.fn() }));
vi.mock("./httpClient", () => ({ getJson }));

const { LocationService } = await import("./location");
const { setLocationTool } = await import("./handlers/interface");

const IPWHO = {
  success: true,
  ip: "1.2.3.4",
  latitude: 19.07,
  longitude: 72.87,
  city: "Mumbai",
  region: "Maharashtra",
};
const pin = (location: InstanceType<typeof LocationService>, place: string) =>
  setLocationTool({ type: "set_my_location", do: "set", place }, { location } as never);

beforeEach(() => {
  getJson.mockReset();
});

it("pins a place only when that place is found, not when the IP fallback answers", async () => {
  // Nominatim finds nothing; the IP lookup would still answer.
  getJson.mockImplementation(async (url: string) => (url.includes("nominatim") ? [] : IPWHO));
  const location = new LocationService();
  const out = await pin(location, "Atlantis");
  expect(out.ok).toBe(false);
  expect(out.summary).toMatch(/couldn't find “Atlantis”/);
  expect(location.pinnedPlace).toBeNull();
  // And auto-detect works again afterwards: the failed pin left nothing cached.
  expect((await location.coords())?.source).toBe("ip");
});

it("says it pinned the place when the place itself resolved", async () => {
  getJson.mockImplementation(async (url: string) =>
    url.includes("nominatim")
      ? [{ lat: "19.05", lon: "72.83", display_name: "Bandra, Mumbai", importance: 0.6 }]
      : IPWHO,
  );
  const location = new LocationService();
  const out = await pin(location, "Bandra");
  expect(out).toMatchObject({ ok: true, summary: "Pinned your location to Bandra, sir." });
  expect(location.pinnedPlace).toBe("Bandra");
  expect((await location.coords())?.source).toBe("pin");
});

it("doesn't let a lookup started before a new pin fill the cache", async () => {
  let answerIp: (v: unknown) => void = () => {};
  getJson.mockImplementation((url: string) =>
    url.includes("nominatim")
      ? Promise.resolve([{ lat: "51.5", lon: "-0.12", display_name: "London", importance: 0.9 }])
      : new Promise((r) => (answerIp = r)),
  );
  const location = new LocationService();
  const early = location.coords(); // auto-detect, waiting on the IP lookup
  await vi.waitFor(() => expect(getJson).toHaveBeenCalled());
  const pinned = await pin(location, "London");
  expect(pinned.ok).toBe(true);
  answerIp(IPWHO);
  expect((await early)?.source).toBe("ip");
  expect((await location.coords())?.source).toBe("pin");
});

it("never asks the WebView for GPS (no location permission is declared)", async () => {
  const getCurrentPosition = vi.fn();
  vi.stubGlobal("navigator", { geolocation: { getCurrentPosition } });
  try {
    getJson.mockImplementation(async () => IPWHO);
    const c = await new LocationService().coords();
    expect(c?.source).toBe("ip");
    expect(getCurrentPosition).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
