/**
 * A fake paired PC for tests: it answers over a fake link with the pc-tools-v1 contract's
 * golden fixtures, and checks the listing's signature as the Kotlin bridge does. Test
 * only; nothing in the app imports it.
 */

import Ajv from "ajv";
import { vi } from "vitest";
import bundle from "../../../../contracts/pc-tools-v1/bundle.json";
import goldenJson from "../../../../contracts/pc-tools-v1/golden.json";
import host from "../../../../contracts/pc-tools-v1/host.json";
import type { KV } from "../memory/store";
import type { PcSignedFields, PcToolsClient, PcToolsLink } from "./pcTools";

export { host };

export interface Fixture {
  schema: string;
  valid: boolean;
  note?: string;
  value: Record<string, unknown>;
  phone?: {
    verdict?: "accept" | "reject";
    reason?: string;
    tools?: string[];
    refused?: string[];
    ok?: boolean;
    cut?: boolean;
    error?: string;
  };
}
const GOLDEN = goldenJson as unknown as Fixture[];
const of = (schema: string) => GOLDEN.filter((f) => f.schema === schema);
export const LISTINGS = of("tools_listing");
export const RESULTS = of("tool_result");
export const GOOD = LISTINGS[0];
export const ISSUED = 1_797_400_000_000;

const ajv = new Ajv({ allErrors: true });
const schemas = bundle.schemas as Record<string, object>;
export const valid = (schema: string, value: unknown) =>
  ajv.validate(schemas[schema], value) === true;

const fromB64u = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(
    atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)),
    (c) => c.charCodeAt(0),
  );
const toB64u = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

/** A DER ECDSA signature (what Java's SHA256withECDSA and Python's cryptography make) as
 *  the raw r‖s WebCrypto takes. */
function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> {
  let i = 2; // SEQUENCE, short-form length: a P-256 signature is at most 72 bytes
  const int = () => {
    if (der[i++] !== 2) throw new Error("not a DER integer");
    const len = der[i++];
    let v = der.slice(i, i + len);
    i += len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const raw = new Uint8Array(64);
  raw.set(int());
  raw.set(int(), 32);
  return raw;
}

/** `DeviceIdentityManager.verifyHostEnvelope` (Kotlin), ported: the pinned SPKI key, its
 *  fingerprint, and SHA256withECDSA (DER) over the host envelope's material. */
export async function kotlinVerify(input: {
  publicKey: string;
  expectedFingerprint: string;
  hostId: string;
  connectionNonce: string;
  counter: number;
  messageType: string;
  taskId: string;
  payloadDigest: string;
  signature: string;
}): Promise<boolean> {
  try {
    const der = fromB64u(input.publicKey);
    const actual = "sha256:" + toB64u(new Uint8Array(await crypto.subtle.digest("SHA-256", der)));
    if (actual !== input.expectedFingerprint) return false;
    const material =
      `aura-envelope-v1\nhost\n${input.hostId}\n${input.connectionNonce}\n${input.counter}\n` +
      `${input.messageType}\n${input.taskId}\n${input.payloadDigest}`;
    const key = await crypto.subtle.importKey(
      "spki",
      der,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      derToRaw(fromB64u(input.signature)),
      new TextEncoder().encode(material),
    );
  } catch {
    return false;
  }
}

export function memoryKV(): KV & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    remove: (k) => void map.delete(k),
  };
}

export type Reply = Fixture | "silent" | ((data: Record<string, unknown>) => unknown);

/** A PC that speaks the contract's golden fixtures over a fake link. */
export function fakePc(opts: { listing?: Reply; result?: Reply } = {}) {
  const sent: Array<{ type: string; data: Record<string, unknown> }> = [];
  const state = { online: true, listing: opts.listing ?? GOOD, result: opts.result ?? RESULTS[0] };
  let client: PcToolsClient | null = null;
  const answer = (reply: Reply, data: Record<string, unknown>, fill: Record<string, unknown>) => {
    if (reply === "silent") return null;
    if (typeof reply === "function") return reply(data);
    return { ...structuredClone(reply.value), ...fill };
  };
  const link: PcToolsLink = {
    online: () => state.online,
    hostId: () => host.host_id,
    send: vi.fn(async (type: string, data: Record<string, unknown>) => {
      if (!state.online) return false;
      sent.push({ type, data });
      queueMicrotask(() => {
        if (type === "tools.list") {
          const reply = answer(state.listing, data, { request_id: data.request_id });
          if (reply) client?.receive({ event: "tools.listing", data: reply });
        }
        if (type === "tools.call") {
          const reply = answer(state.result, data, {
            call_id: data.call_id,
            idempotency_key: data.idempotency_key,
          });
          if (reply) client?.receive({ event: "tools.result", data: reply });
        }
      });
      return true;
    }),
    verify: vi.fn(async (input: PcSignedFields & { payloadDigest: string }) =>
      kotlinVerify({
        ...input,
        publicKey: host.host_public_key,
        expectedFingerprint: host.host_fingerprint,
        hostId: host.host_id,
      }),
    ),
  };
  return {
    link,
    sent,
    state,
    attach(c: PcToolsClient) {
      client = c;
      return c;
    },
  };
}
