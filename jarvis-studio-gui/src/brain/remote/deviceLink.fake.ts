/**
 * A fake paired PC that speaks devices-v1 for tests: it answers node.hello, hand-offs,
 * files the phone offers (by fetching them chunk by chunk) and pulls (by offering a file
 * it holds and serving the phone's fetches). Every message the phone sends is checked
 * against the contract's JSON Schemas with ajv, so a test fails on a malformed send. A
 * fake native half stands in for DeviceLink.kt. Test only; nothing in the app imports it.
 */

import Ajv from "ajv";
import { vi } from "vitest";
import bundle from "../../../../contracts/devices-v1/bundle.json";
import goldenJson from "../../../../contracts/devices-v1/golden.json";
import type { DeviceFileReply } from "../platform";
import type { DeviceLinkClient, DeviceLinkTransport, DeviceNative } from "./deviceLink";
import { sha256Hex, toBase64 } from "./deviceLink";

export interface DeviceFixture {
  schema: string;
  valid: boolean;
  note?: string;
  value: Record<string, unknown>;
}
export const DEVICE_GOLDEN = goldenJson as unknown as DeviceFixture[];
export const ISSUED = 1_797_400_000_000;
const first = (schema: string, valid = true) => {
  const f = DEVICE_GOLDEN.find((g) => g.schema === schema && g.valid === valid);
  if (!f) throw new Error(`no ${schema} fixture`);
  return structuredClone(f.value);
};
export const PC_STATUS = first("node_status");

const ajv = new Ajv({ allErrors: true });
const schemas = bundle.schemas as Record<string, object>;
const PHONE_TO_PC = bundle.messages.phone_to_pc as Record<string, string>;

/** Is this phone→PC message valid under its devices-v1 schema? */
export function validSend(type: string, data: unknown): boolean {
  const schema = PHONE_TO_PC[type];
  return !!schema && ajv.validate(schemas[schema], data) === true;
}
export function schemaErrors(): string {
  return ajv.errorsText(ajv.errors);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

type Data = Record<string, unknown>;
export interface PcFile {
  filename: string;
  bytes: Uint8Array;
  mediaType?: string;
  /** Lie about the checksum (a damaged transfer). */
  badSha?: boolean;
}

export interface FakeDevicePcOptions {
  /** node.hello: answer with this status, or stay silent. */
  status?: Data | "silent";
  /** handoff.offer: the status the PC reports, or silent. */
  handoff?: "opened" | "shown" | "refused" | "silent";
  /** artifact.offer from the phone: fetch it all then say saved, refuse it, or stay silent. */
  takeFiles?: "save" | "refuse" | "silent";
  /** artifact.pull: the files this PC holds, by artifact id. */
  files?: Record<string, PcFile>;
}

/** A PC on the other end of a fake signed link. */
export function fakeDevicePc(opts: FakeDevicePcOptions = {}) {
  const sent: Array<{ type: string; data: Data }> = [];
  const invalid: Array<{ type: string; errors: string }> = [];
  const state = { online: true };
  const received: Record<string, Uint8Array> = {};
  const fetching = new Map<string, { size: number; parts: Uint8Array[] }>();
  let client: DeviceLinkClient | null = null;
  const toPhone = (event: string, data: Data) =>
    queueMicrotask(() => client?.receive({ event, data }));

  const fetchNext = (id: string, offset: number) => {
    const f = fetching.get(id);
    if (!f) return;
    toPhone("artifact.fetch", {
      contract_version: "1.0.0",
      artifact_id: id,
      offset,
      length: Math.max(1, Math.min(262_144, f.size - offset)),
    });
  };

  const onSend = async (type: string, data: Data) => {
    if (type === "node.hello") {
      if (opts.status === "silent") return;
      toPhone("node.status", {
        ...structuredClone(opts.status ?? PC_STATUS),
        request_id: data.request_id,
      });
    }
    if (type === "handoff.offer") {
      const status = opts.handoff ?? "opened";
      if (status === "silent") return;
      toPhone("handoff.result", {
        contract_version: "1.0.0",
        handoff_id: data.handoff_id,
        status,
        ...(status === "refused"
          ? {
              error: {
                code: "not_accepted",
                message: "This PC is set not to open links from the phone.",
              },
            }
          : {}),
        completed_at_ms: ISSUED + 2_000,
      });
    }
    if (type === "artifact.offer") {
      const m = data.manifest as Data;
      const id = String(m.artifact_id);
      const mode = opts.takeFiles ?? "save";
      if (mode === "silent") return;
      if (mode === "refuse") {
        toPhone("artifact.done", {
          contract_version: "1.0.0",
          artifact_id: id,
          status: "refused",
          error: { code: "not_accepted", message: "This PC is set not to take files." },
        });
        return;
      }
      fetching.set(id, { size: Number(m.size), parts: [] });
      fetchNext(id, 0);
    }
    if (type === "artifact.chunk") {
      const id = String(data.artifact_id);
      const f = fetching.get(id);
      if (!f) return;
      if (data.error) {
        fetching.delete(id);
        return;
      }
      const bytes = fromBase64(String(data.data ?? ""));
      f.parts.push(bytes);
      const got = f.parts.reduce((n, p) => n + p.length, 0);
      if (data.eof || got >= f.size) {
        fetching.delete(id);
        received[id] = join(f.parts);
        toPhone("artifact.done", {
          contract_version: "1.0.0",
          artifact_id: id,
          status: "saved",
          saved_as: "From phone.pdf",
        });
      } else fetchNext(id, got);
    }
    if (type === "artifact.pull") {
      const id = String(data.artifact_id);
      const file = opts.files?.[id];
      if (!file) {
        toPhone("artifact.done", {
          contract_version: "1.0.0",
          artifact_id: id,
          status: "failed",
          error: { code: "unknown_artifact", message: "That file isn't listed any more." },
        });
        return;
      }
      const sha = file.badSha ? "0".repeat(64) : await sha256Hex(file.bytes);
      toPhone("artifact.offer", {
        contract_version: "1.0.0",
        offer_id: `offer_${id}`,
        request_id: data.request_id,
        purpose: "pull",
        manifest: {
          contract_version: "1.0.0",
          artifact_id: id,
          filename: file.filename,
          media_type: file.mediaType ?? "application/pdf",
          size: file.bytes.length,
          sha256: sha,
          task_id: "pull-task",
          owning_device: "windows",
        },
        expires_at_ms: ISSUED + 30 * 60_000,
      });
    }
    if (type === "artifact.fetch") {
      const id = String(data.artifact_id);
      const file = Object.entries(opts.files ?? {}).find(([k]) => k === id)?.[1];
      const offset = Number(data.offset);
      const slice = file
        ? file.bytes.subarray(offset, offset + Number(data.length))
        : new Uint8Array();
      toPhone("artifact.chunk", {
        contract_version: "1.0.0",
        artifact_id: id,
        offset,
        data: toBase64(slice),
        eof: !file || offset + slice.length >= file.bytes.length,
      });
    }
  };

  const link: DeviceLinkTransport = {
    online: () => state.online,
    hostId: () => "host-golden-0001",
    send: vi.fn(async (type: string, data: Record<string, unknown>) => {
      if (!state.online) return false;
      sent.push({ type, data });
      if (!validSend(type, data)) invalid.push({ type, errors: schemaErrors() });
      await onSend(type, data);
      return true;
    }),
  };

  return {
    link,
    sent,
    invalid,
    state,
    received,
    types: () => sent.map((m) => m.type),
    /** The PC sends an event of its own (an offer, a hand-off, a status). */
    push(event: string, data: Data) {
      client?.receive({ event, data });
    },
    attach(c: DeviceLinkClient) {
      client = c;
      return c;
    },
  };
}

/** DeviceLink.kt as a fake: a temp file in memory, the SHA-256 checked on finish. */
export function fakeDeviceNative(opts: { handoff?: "ok" | "fail"; onDevice?: boolean } = {}) {
  const transfers = new Map<string, { parts: Uint8Array[]; sha256: string; name: string }>();
  const saved: Array<{ name: string; bytes: Uint8Array }> = [];
  const shown: Array<Record<string, string>> = [];
  const ops: string[] = [];
  const native: DeviceNative = {
    handoff: vi.fn(async (args) => {
      if (opts.onDevice === false) return null;
      shown.push(args);
      return opts.handoff === "fail"
        ? { ok: false, summary: "Notifications are off for JARVIS.", code: "failed" }
        : { ok: true, summary: "Shown." };
    }),
    file: vi.fn(async (args): Promise<DeviceFileReply | null> => {
      if (opts.onDevice === false) return null;
      ops.push(args.op);
      if (args.op === "begin") {
        transfers.set(args.transferId, { parts: [], sha256: args.sha256, name: args.filename });
        return { ok: true, summary: "ready" };
      }
      const t = transfers.get(args.transferId);
      if (args.op === "abort") {
        transfers.delete(args.transferId);
        return { ok: true, summary: "dropped" };
      }
      if (!t) return { ok: false, summary: "No such transfer.", code: "bad_request" };
      if (args.op === "append") {
        t.parts.push(fromBase64(args.data));
        return { ok: true, summary: "appended" };
      }
      const bytes = join(t.parts);
      transfers.delete(args.transferId);
      if ((await sha256Hex(bytes)) !== t.sha256)
        return { ok: false, summary: "The file arrived damaged.", code: "checksum_mismatch" };
      saved.push({ name: t.name, bytes });
      return {
        ok: true,
        summary: "saved",
        savedAs: t.name,
        outboxPath: `/outbox/${t.name}`,
        bytes: bytes.length,
      };
    }),
  };
  return { native, saved, shown, ops, transfers };
}
