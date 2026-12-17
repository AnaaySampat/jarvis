/**
 * Phone, PC and TV as one (MASTERPLAN idea 12, contract `contracts/devices-v1`,
 * `docs/DEVICES.md`): the Rust core's decisions, typed. Every check of what crosses the
 * paired link is `core/src/remote/devices.rs`; this file only names the calls. The client
 * that does the effects (the link, the clock, the bytes, the native saves) is
 * `deviceLink.ts`; the tools are `devices` and `device_plan` (handlers/devices.ts).
 */

import type { ToolResult } from "../types";
import { coreCall } from "../core";

export const DEVICES_CONTRACT = "1.0.0";
/** bundle.json `limits` (the core's copy is tested against the file). */
export const MAX_FILE_BYTES = 52_428_800;
export const CHUNK_BYTES = 262_144;
export const OFFER_TTL_MS = 30 * 60_000;
export const NODE_FRESH_MS = 2 * 60_000;
export const MAX_PLAN_STEPS = 6;

export interface Verdict {
  ok: boolean;
  reason?: string;
}

/** One devices-v1 message against its schema (`node_hello`, `artifact_chunk`…). */
export function checkMessage(schema: string, data: unknown): Verdict {
  return coreCall("remote.check_device_message", schema, data ?? null);
}

/** A PC event: is it a devices-v1 message this phone takes (`schema` empty when it isn't
 *  one), and is it shaped right? */
export function checkIncoming(
  event: string,
  data: unknown,
): { ok: boolean; schema: string; reason?: string } {
  return coreCall("remote.check_device_incoming", event, data ?? null);
}

export interface Accept {
  ok: boolean;
  code?: "bad_request" | "too_large" | "blocked_type" | "expired";
  message: string;
  filename: string;
  media_type: string;
  size: number;
}

/** An `artifact.offer` as the phone judges it: taken, or the code it is refused with. */
export function receiveManifest(offer: unknown, nowMs: number): Accept {
  return coreCall("remote.receive_manifest", offer ?? null, nowMs);
}

export interface ChunkVerdict {
  ok: boolean;
  bytes: number;
  last: boolean;
  code?: string;
  message?: string;
}

export function checkChunk(
  chunk: unknown,
  expect: { artifactId: string; offset: number; size: number },
): ChunkVerdict {
  return coreCall("remote.check_chunk", chunk ?? null, expect);
}

export interface Serve {
  ok: boolean;
  artifact_id: string;
  offset: number;
  length: number;
  eof: boolean;
  code?: string;
  message?: string;
}

/** How to answer one `artifact.fetch`: only for an id this phone registered. */
export function serveFetch(
  fetch: unknown,
  registered: { artifactId: string; size: number; expiresAtMs: number } | null,
  nowMs: number,
): Serve {
  return coreCall("remote.serve_fetch", fetch ?? null, registered, nowMs);
}

export function safeFilename(name: string): string {
  return coreCall("remote.safe_filename", name);
}

export interface Built {
  ok: boolean;
  reason?: string;
  message?: Record<string, unknown>;
}

export function buildHandoff(input: {
  handoffId: string;
  kind: "url" | "text";
  url?: string;
  text?: string;
  title?: string;
  nowMs: number;
}): Built {
  return coreCall("remote.handoff_offer", input);
}

export function buildOffer(input: {
  offerId: string;
  requestId?: string;
  purpose: "send" | "pull" | "handoff";
  note?: string;
  artifactId: string;
  filename: string;
  size: number;
  sha256: string;
  taskId: string;
  nowMs: number;
}): Built {
  return coreCall("remote.offer_manifest", input);
}

/** The first http(s) link in text that isn't the user's; only a link is ever taken. */
export function extractUrl(text: string): string | null {
  return coreCall("remote.extract_url", text);
}

export interface HandoffNotice {
  accept: boolean;
  code?: string;
  handoff_id: string;
  kind: string;
  title: string;
  url?: string;
  text?: string;
}

export function incomingHandoff(offer: unknown, on: boolean): HandoffNotice {
  return coreCall("remote.incoming_handoff", offer ?? null, on);
}

export function handoffReply(result: unknown, kind: string): ToolResult {
  return coreCall("remote.handoff_reply", result ?? null, kind);
}

export function doneReply(done: unknown, filename: string): ToolResult {
  return coreCall("remote.done_reply", done ?? null, filename);
}

export interface NodeView {
  nodeId: string;
  kind: string;
  name: string;
  online: boolean;
  presence: string;
  capabilities: string[];
  words: string;
}

export function nodeView(
  node: unknown,
  lastSeenMs: number,
  nowMs: number,
  linkUp: boolean,
): NodeView {
  return coreCall("remote.node_view", node ?? null, lastSeenMs, nowMs, linkUp);
}

export interface DeviceLine {
  kind: "phone" | "pc" | "tv";
  name?: string;
  state: "this" | "online" | "offline" | "not_paired" | "not_set_up" | "unreachable" | "standby";
  detail?: string;
}

export function devicesNote(lines: DeviceLine[]): string {
  return coreCall("remote.devices_note", lines);
}

export interface PlanFacts {
  pcPaired: boolean;
  pcOnline: boolean;
  linkOn: boolean;
  tvPaired: boolean;
}

export interface PlanStep {
  step: number;
  kind:
    | "pc.task"
    | "pc.tool"
    | "pc.get_newest_file"
    | "pc.open"
    | "pc.send_file"
    | "phone.tool"
    | "tv.cast";
  device: "phone" | "pc" | "tv";
  asks: "device" | "own" | "none";
  makes_file: boolean;
  args: Record<string, unknown>;
}

export interface PlanVerdict {
  ok: boolean;
  reason?: string;
  steps: PlanStep[];
  outline: string[];
}

/** A whole cross-device plan, checked before anything runs. */
export function checkPlan(stepsText: string, facts: PlanFacts): PlanVerdict {
  return coreCall("remote.check_plan", stepsText, facts);
}

export function planReport(
  outline: string[],
  outcomes: { step: number; ok: boolean; summary: string }[],
): ToolResult {
  return coreCall("remote.plan_report", outline, outcomes);
}

export interface RecentFile {
  name: string;
  modified: string;
  artifactId: string;
}

/** The PC's `files.recent` answer, read by id. */
export function recentFiles(text: string): RecentFile[] {
  return coreCall("remote.recent_files", text);
}

/** `{"from_step": n}`'s n, or null. */
export function fromStep(v: unknown): number | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const n = (v as { from_step?: unknown }).from_step;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}
