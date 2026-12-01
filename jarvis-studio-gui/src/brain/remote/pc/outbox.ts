/**
 * The signed outbound queue: every message to the PC is signed through the native
 * identity bridge on a per-socket promise chain, then written to the socket.
 *
 * `send()` is fire-and-forget; `sendConfirmed()` resolves with whether the signed
 * envelope actually reached the socket.
 */

import { envelopeContent, payloadDigest } from "./envelope";
import { withIdentityBridgeRetry, type DeviceIdentityBridge } from "./identity";
import { OPEN, type WebSocketLike } from "./types";
import type { HostSession } from "./session";

export interface SignedOutboxDeps {
  session: HostSession;
  identity: DeviceIdentityBridge;
  currentSocket(): WebSocketLike | null;
  sendRaw(payload: unknown, ws: WebSocketLike): boolean;
  /** A local signing failure: drop the link and reconnect (not an identity verdict). */
  bailTransient(ws: WebSocketLike, why: string): void;
}

export class SignedOutbox {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SignedOutboxDeps) {}

  /** Each socket owns its queue. A native bridge callback from a dead socket
   * may still be pending; it must neither block nor mutate its replacement. */
  reset(): void {
    this.chain = Promise.resolve();
  }

  /**
   * Fire-and-forget: true here means "accepted for sending", NOT "the PC got it".
   * The signed write happens later on the outbound chain and can still be dropped.
   * Any path that TELLS THE USER something was sent must use `sendConfirmed`.
   */
  send(payload: unknown): boolean {
    return this.enqueue(payload) !== null;
  }

  /**
   * Same write, but resolves with whether the signed envelope actually reached the
   * socket. Signing goes through the native identity bridge, which this file
   * documents as prone to dropped callbacks — so a STOP that was merely queued used
   * to be reported to the user as "hard stop sent" while the PC kept running.
   */
  async sendConfirmed(payload: unknown): Promise<boolean> {
    const queued = this.enqueue(payload);
    if (!queued) return false;
    try {
      return await queued;
    } catch {
      return false;
    }
  }

  /** Queue one signed write. Returns null when the socket can't take it at all,
   *  otherwise a promise resolving true once it was handed to the socket. */
  private enqueue(payload: unknown): Promise<boolean> | null {
    const { session, identity } = this.deps;
    const ws = this.deps.currentSocket();
    if (!ws || ws.readyState !== OPEN || !session.authenticated) return null;
    if (!session.connectionNonce || !session.deviceId) return null;
    const body =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
    const messageType = typeof body?.type === "string" ? body.type : "";
    const data = body?.data;
    const nestedTask =
      data && typeof data === "object" ? (data as Record<string, unknown>).task_id : "";
    const taskId =
      typeof body?.task_id === "string"
        ? body.task_id
        : typeof nestedTask === "string"
          ? nestedTask
          : "";
    if (!messageType) return null;
    const nonce = session.connectionNonce;
    let settle: (delivered: boolean) => void = () => {};
    const delivered = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    this.chain = this.chain
      .then(async () => {
        if (
          this.deps.currentSocket() !== ws ||
          !session.authenticated ||
          session.connectionNonce !== nonce
        ) {
          settle(false);
          return;
        }
        const digest = await payloadDigest(envelopeContent(body!));
        const signed = await withIdentityBridgeRetry(() =>
          identity.signEnvelope({
            connectionNonce: nonce,
            messageType,
            taskId,
            payloadDigest: digest,
          }),
        );
        if (!signed.ok || signed.deviceId !== session.deviceId || !signed.signature) {
          settle(false);
          throw new Error("native envelope signing failed");
        }
        if (
          this.deps.currentSocket() !== ws ||
          !session.authenticated ||
          session.connectionNonce !== nonce
        ) {
          settle(false);
          return;
        }
        const wrote = this.deps.sendRaw(
          {
            ...body,
            auth: {
              device_id: signed.deviceId,
              connection_nonce: nonce,
              counter: signed.counter,
              signature: signed.signature,
            },
          },
          ws,
        );
        settle(wrote !== false);
      })
      .catch((error) => {
        settle(false);
        // A local signing failure is NOT an identity verdict — drop and reconnect;
        // if the identity truly changed, the next handshake surfaces the real
        // server-side verdict (pairing_required / auth.denied).
        const why = error instanceof Error ? error.message : String(error);
        this.deps.bailTransient(ws, `outbound envelope signing failed: ${why}`);
      });
    return delivered;
  }
}
