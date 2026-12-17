import { expect, it } from "vitest";
import { sanitizeCastConfig } from "./storage";

it("keeps a chosen Cast device only with an id and a literal address", () => {
  expect(
    sanitizeCastConfig({
      id: "a1b2-c3",
      name: "Bedroom\u0007 TV\u2028",
      model: "Chromecast",
      host: "192.168.1.40",
      port: 8009,
      extra: "dropped",
    }),
  ).toEqual({
    id: "a1b2-c3",
    name: "Bedroom TV",
    model: "Chromecast",
    host: "192.168.1.40",
    port: 8009,
  });
  expect(sanitizeCastConfig({ id: "x", host: "fe80::1%wlan0" })).toEqual({
    id: "x",
    name: "Cast device",
    host: "fe80::1%wlan0",
    port: 8009,
  });
  expect(sanitizeCastConfig({ id: "x", host: "evil.example.com" })).toBeNull();
  expect(sanitizeCastConfig({ id: "", host: "192.168.1.40" })).toBeNull();
  expect(sanitizeCastConfig({ id: "x/../y", host: "192.168.1.40" })).toBeNull();
  expect(sanitizeCastConfig({ id: "x", host: "192.168.1.40", port: 99999 })?.port).toBe(8009);
  expect(sanitizeCastConfig(null)).toBeNull();
});
