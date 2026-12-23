import { expect, it } from "vitest";
import { readPairingCode } from "./pairing";

const NOW = 1_800_000_000_000;
const code = (over = {}) => ({
  kind: "aura.pairing",
  host: "100.1.2.3",
  port: 8765,
  host_id: "h1",
  host_fingerprint: "SHA256:aa",
  host_public_key: "key",
  challenge_id: "c1",
  expires_at: NOW / 1000 + 60,
  scopes: ["tasks"],
  ...over,
});
const read = (value) => readPairingCode(JSON.stringify(value), NOW);

it("reads the PC's code, bare or in its envelope", () => {
  const want = { host: "100.1.2.3", port: "8765", hostId: "h1", pairingChallengeId: "c1" };
  expect(read(code()).pair).toMatchObject(want);
  expect(read({ payload: code() }).pair).toMatchObject(want);
});

it("never takes a PIN or a token from the code", () => {
  expect(JSON.stringify(read(code({ pin: "123456", token: "t0p" })).pair)).not.toMatch(
    /123456|t0p/,
  );
});

it("pairs nothing from another code, one that has run out, or one that can't run tasks", () => {
  expect(readPairingCode("https://example.com", NOW)).toEqual({ problem: expect.any(String) });
  expect(read(code({ kind: "wifi" })).pair).toBeUndefined();
  expect(read(null).pair).toBeUndefined();
  expect(read(code({ expires_at: NOW / 1000 })).problem).toContain("run out");
  expect(read(code({ scopes: ["screen"] })).pair).toBeUndefined();
  expect(read(code({ host_public_key: "" })).pair).toBeUndefined();
});
