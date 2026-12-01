/**
 * The per-connection authentication state and handshake: verifying the host's
 * challenge against the pinned identity, answering with a signed auth.response,
 * claiming a pairing from the QR challenge + PIN, and verifying every later
 * host-signed envelope (monotonic counter, bound to this connection's nonce).
 *
 * Trust-on-first-use is forbidden here: all three host pins come from the expiring
 * QR or an existing pairing, never from the untrusted connection.
 */

import { envelopeContent, payloadDigest } from "./envelope";
import { IdentityRejected, withIdentityBridgeRetry, type DeviceIdentityBridge } from "./identity";
import type { RemotePCConfig, WebSocketLike } from "./types";

export interface HostSessionDeps {
  /** The shared, mutable pairing config (the PIN is dropped from it once consumed). */
  cfg: RemotePCConfig;
  identity: DeviceIdentityBridge;
  /** Is `ws` still the client's current socket? */
  isCurrent(ws: WebSocketLike): boolean;
  sendRaw(payload: unknown, ws: WebSocketLike): boolean;
}

export class HostSession {
  deviceId = "";
  authenticated = false;
  connectionNonce = "";
  hostId = "";
  lastHostCounter = 0;
  pairingAttempted = false;
  /** True once THIS connection received auth.challenge — i.e. the server's
   * identity layer actually engaged. A 1008 close before that is a transport
   * gate (e.g. plaintext LAN refused), not an identity verdict. */
  sawChallenge = false;

  constructor(private readonly deps: HostSessionDeps) {}

  /** A fresh socket opened: nothing is trusted until the pinned host's auth.ready verifies. */
  resetForOpen(): void {
    this.authenticated = false;
    this.connectionNonce = "";
    this.hostId = "";
    this.lastHostCounter = 0;
    this.pairingAttempted = false;
    this.sawChallenge = false;
  }

  /** The connection is gone (or being closed). */
  dropAuthentication(): void {
    this.authenticated = false;
    this.connectionNonce = "";
  }

  async handleAuthChallenge(data: Record<string, unknown>, ws: WebSocketLike): Promise<void> {
    const { cfg, identity } = this.deps;
    if (!this.deps.isCurrent(ws)) return;
    this.sawChallenge = true;
    const hostId = typeof data.host_id === "string" ? data.host_id : "";
    const fingerprint = typeof data.host_fingerprint === "string" ? data.host_fingerprint : "";
    const publicKey = typeof data.host_public_key === "string" ? data.host_public_key : "";
    const nonce = typeof data.nonce === "string" ? data.nonce : "";
    const connectionId = typeof data.connection_id === "string" ? data.connection_id : "";
    const signature = typeof data.signature === "string" ? data.signature : "";
    const expiresAt = Number(data.expires_at);
    if (
      !hostId ||
      !fingerprint ||
      !publicKey ||
      !nonce ||
      !connectionId ||
      !signature ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt * 1000 <= Date.now()
    )
      throw new Error("invalid host challenge");
    // Trust-on-first-use is forbidden: all three pins come from the expiring QR
    // or an existing pairing, never from this untrusted connection.
    if (
      !cfg.hostId ||
      !cfg.hostFingerprint ||
      !cfg.hostPublicKey ||
      hostId !== cfg.hostId ||
      fingerprint !== cfg.hostFingerprint ||
      publicKey !== cfg.hostPublicKey
    )
      throw new IdentityRejected("host pin mismatch — re-scan the pairing QR");
    const verified = await withIdentityBridgeRetry(() =>
      identity.verifyHostChallenge({
        publicKey,
        expectedFingerprint: fingerprint,
        hostId,
        nonce,
        expiresAt,
        connectionId,
        signature,
      }),
    );
    // ok:true + verified:false is a DEFINITIVE bad signature (host key mismatch).
    // ok:false means the native layer itself failed — transient, retry the link.
    if (verified.ok && !verified.verified) {
      throw new IdentityRejected("host challenge signature failed");
    }
    if (!verified.ok) throw new Error("host challenge verification unavailable");
    if (!this.deps.isCurrent(ws)) return;
    this.hostId = hostId;
    this.connectionNonce = nonce;
    this.lastHostCounter = 0;

    const auth = await withIdentityBridgeRetry(() => identity.signAuth({ hostId, nonce }));
    if (!this.deps.isCurrent(ws)) return;
    if (!auth.ok || !auth.deviceId || !auth.signature || !Number.isSafeInteger(auth.counter)) {
      throw new Error("phone authentication signature failed");
    }
    this.deviceId = auth.deviceId;
    if (
      !this.deps.sendRaw(
        {
          type: "auth.response",
          data: {
            host_id: hostId,
            device_id: auth.deviceId,
            nonce,
            counter: auth.counter,
            signature: auth.signature,
          },
        },
        ws,
      )
    )
      throw new Error("authentication connection closed");
  }

  async handlePairingRequired(ws: WebSocketLike): Promise<void> {
    const { cfg, identity } = this.deps;
    const challengeId = (cfg.pairingChallengeId || "").trim();
    const pin = (cfg.pin || "").trim();
    if (!this.deps.isCurrent(ws)) return;
    // The server demands pairing and we have no usable one-shot QR challenge, or no
    // PIN was entered — reconnecting can never fix either. Terminal: the user must
    // re-scan the QR and type the 6-digit PIN shown on the PC.
    if (!challengeId || !pin || !this.hostId || !this.connectionNonce || this.pairingAttempted) {
      throw new IdentityRejected(
        "this PC doesn't know this phone — scan a fresh pairing QR and enter the PIN shown on the PC",
      );
    }
    this.pairingAttempted = true;
    const claim = await withIdentityBridgeRetry(() =>
      identity.signPairing({
        hostId: this.hostId,
        challengeId,
        connectionNonce: this.connectionNonce,
        deviceName: cfg.deviceName || "Aura phone",
      }),
    );
    if (!this.deps.isCurrent(ws)) return;
    if (!claim.ok || !claim.deviceId || !claim.publicKey || !claim.signature) {
      throw new Error("phone pairing signature failed");
    }
    this.deviceId = claim.deviceId;
    // The PIN is a plain field, NOT part of the signed material — the host verifies
    // the signature over pairing_signing_bytes (which excludes the PIN) and checks
    // the PIN separately (constant-time), exactly as device_identity.claim_pairing does.
    if (
      !this.deps.sendRaw(
        {
          type: "pairing.claim",
          data: {
            challenge_id: challengeId,
            device_id: claim.deviceId,
            public_key: claim.publicKey,
            fingerprint: claim.fingerprint || "",
            device_name: claim.deviceName || cfg.deviceName || "Aura phone",
            pin,
            signature: claim.signature,
          },
        },
        ws,
      )
    )
      throw new Error("pairing connection closed");
  }

  async verifyHostMessage(msg: Record<string, unknown>, ws: WebSocketLike): Promise<boolean> {
    const { cfg, identity } = this.deps;
    const auth = msg.auth;
    if (!auth || typeof auth !== "object") return false;
    const envelope = auth as Record<string, unknown>;
    const counter = Number(envelope.counter);
    const event = typeof msg.event === "string" ? msg.event : "";
    const data = msg.data;
    const nestedTask =
      data && typeof data === "object" ? (data as Record<string, unknown>).task_id : "";
    const taskId =
      typeof msg.task_id === "string"
        ? msg.task_id
        : typeof nestedTask === "string"
          ? nestedTask
          : "";
    if (
      !this.connectionNonce ||
      !event ||
      !Number.isSafeInteger(counter) ||
      counter <= this.lastHostCounter ||
      envelope.host_id !== this.hostId ||
      envelope.connection_nonce !== this.connectionNonce ||
      typeof envelope.signature !== "string"
    ) {
      console.error(
        `[RemotePC] host envelope pre-check failed: event=${event} ` +
          `counter=${String(envelope.counter)} last=${this.lastHostCounter} ` +
          `hostIdMatch=${envelope.host_id === this.hostId} ` +
          `nonceMatch=${envelope.connection_nonce === this.connectionNonce} ` +
          `sig=${typeof envelope.signature}`,
      );
      return false;
    }
    const signature = envelope.signature;
    const hostId = this.hostId;
    const connectionNonce = this.connectionNonce;
    const digest = await payloadDigest(envelopeContent(msg));
    if (!this.deps.isCurrent(ws)) return false;
    // Bridge failures propagate (→ transient reconnect); only a definitive
    // negative from a WORKING verifier returns false.
    const verified = await withIdentityBridgeRetry(() =>
      identity.verifyHostEnvelope({
        publicKey: cfg.hostPublicKey || "",
        expectedFingerprint: cfg.hostFingerprint || "",
        hostId,
        connectionNonce,
        counter,
        messageType: event,
        taskId,
        payloadDigest: digest,
        signature,
      }),
    );
    if (!this.deps.isCurrent(ws)) return false;
    if (!verified.ok || !verified.verified) {
      console.error(
        `[RemotePC] host envelope SIGNATURE failed: event=${event} counter=${counter} ` +
          `task=${taskId} digest=${digest} ok=${verified.ok}`,
      );
      return false;
    }
    this.lastHostCounter = counter;
    return true;
  }
}
