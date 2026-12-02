import { describe, expect, it } from "vitest";
import { LOCATION_REUSE_MS, locationSource } from "./context";

describe("locationSource (one location fix across requests)", () => {
  it("serves later requests from the same service, so its cached fix isn't looked up again", () => {
    let now = 1_000;
    const location = locationSource(() => now);
    const first = location(undefined);
    now += LOCATION_REUSE_MS - 1;
    expect(location(undefined)).toBe(first);
    expect(location("")).toBe(first);
  });

  it("starts over when the fix is old enough that the phone may have moved", () => {
    let now = 1_000;
    const location = locationSource(() => now);
    const first = location(undefined);
    now += LOCATION_REUSE_MS + 1;
    expect(location(undefined)).not.toBe(first);
  });

  it("starts over when the configured pin changes", () => {
    const location = locationSource(() => 0);
    const home = location("Pune");
    expect(location(" Pune ")).toBe(home);
    const away = location("Goa");
    expect(away).not.toBe(home);
    expect(away.pinnedPlace).toBe("Goa");
    expect(location(undefined).pinnedPlace).toBeNull();
  });

  it("keeps a pin set_my_location made to its own request, as before", () => {
    const location = locationSource(() => 0);
    const during = location("Pune");
    during.setPinned("Paris"); // the tool, mid-request
    const next = location("Pune");
    expect(next).not.toBe(during);
    expect(next.pinnedPlace).toBe("Pune");
    const cleared = location(undefined);
    cleared.clearPinned(); // clearing with no configured pin changes nothing
    expect(location(undefined)).toBe(cleared);
  });
});
