/**
 * RemotePC — the phone's WebSocket client for the user's paired Windows PC (Phase 3).
 *
 * Remote tasks use the versioned v2 task protocol.  A task has a stable ID and
 * idempotency key, is explicitly accepted, can be resubscribed with an event
 * cursor after reconnect, and only completes from a correlated terminal task
 * event/status. Ambient chat/telemetry events can never complete or keep a task
 * alive.
 *
 * Authentication is device-key based. No bearer credential is accepted in URLs,
 * WebSocket protocols, storage, or compatibility flags.
 *
 * The implementation lives in `./pc/` (types, identity, envelope, routes,
 * session/handshake, outbox, tasks, approvals, task results, client). This file is
 * the stable entry point: it re-exports exactly the public surface.
 */

export { RemotePC } from "./pc/client";
export { screenshotArtifacts } from "./pc/taskResult";
export { sanitizeWakeTargets } from "./pc/routes";
export type { IdentityInfo, IdentitySigned, DeviceIdentityBridge } from "./pc/identity";
export type {
  RemoteEvent,
  RemotePCConfig,
  RemotePCOptions,
  RemoteState,
  WakeTarget,
} from "./pc/types";
