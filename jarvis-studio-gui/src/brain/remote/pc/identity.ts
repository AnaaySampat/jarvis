/**
 * Device identity: the native Keystore bridge contract (sign / verify over Tauri
 * `invoke`), the retry wrapper every bridge call goes through, and the one error
 * class that means a DEFINITIVE identity verdict.
 */

import { invoke } from "@tauri-apps/api/core";

export interface IdentityInfo {
  ok: boolean;
  deviceId: string;
  publicKey: string;
  fingerprint: string;
  summary?: string;
}

export interface IdentitySigned {
  ok: boolean;
  deviceId: string;
  counter: number;
  signature: string;
  publicKey?: string;
  fingerprint?: string;
  deviceName?: string;
  summary?: string;
}

export interface DeviceIdentityBridge {
  info(): Promise<IdentityInfo>;
  signAuth(input: { hostId: string; nonce: string }): Promise<IdentitySigned>;
  signEnvelope(input: {
    connectionNonce: string;
    messageType: string;
    taskId: string;
    payloadDigest: string;
  }): Promise<IdentitySigned>;
  signPairing(input: {
    hostId: string;
    challengeId: string;
    connectionNonce: string;
    deviceName: string;
  }): Promise<IdentitySigned>;
  verifyHostChallenge(input: {
    publicKey: string;
    expectedFingerprint: string;
    hostId: string;
    nonce: string;
    expiresAt: number;
    connectionId: string;
    signature: string;
  }): Promise<{ ok: boolean; verified: boolean }>;
  verifyHostEnvelope(input: {
    publicKey: string;
    expectedFingerprint: string;
    hostId: string;
    connectionNonce: string;
    counter: number;
    messageType: string;
    taskId: string;
    payloadDigest: string;
    signature: string;
  }): Promise<{ ok: boolean; verified: boolean }>;
}

export const nativeIdentityBridge: DeviceIdentityBridge = {
  info: () => invoke<IdentityInfo>("plugin:phone|identity_info"),
  signAuth: (input) => invoke<IdentitySigned>("plugin:phone|identity_sign_auth", input),
  signEnvelope: (input) => invoke<IdentitySigned>("plugin:phone|identity_sign_envelope", input),
  signPairing: (input) => invoke<IdentitySigned>("plugin:phone|identity_sign_pairing", input),
  verifyHostChallenge: (input) =>
    invoke<{ ok: boolean; verified: boolean }>(
      "plugin:phone|identity_verify_host_challenge",
      input,
    ),
  verifyHostEnvelope: (input) =>
    invoke<{ ok: boolean; verified: boolean }>("plugin:phone|identity_verify_host_envelope", input),
};

/** The native identity bridge (Tauri invoke into the Kotlin plugin) occasionally
 * drops a call's callback under load or around a WebView reload — surfaced as
 * "[TAURI] Couldn't find callback id ..." in logcat. Critically, the orphaned
 * call does NOT reject: its promise just never settles, so a plain try/retry
 * never even reaches the catch block and hangs until the HOST's own 20s
 * handshake-reply timeout kills the connection first. Race every attempt
 * against a short local timeout so a hang is treated as a failure and retried,
 * instead of silently consuming the entire host-side window. */
export async function withIdentityBridgeRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  perAttemptMs = 4_000,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await new Promise<T>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("native identity call timed out")),
          perAttemptMs,
        );
        fn().then(
          (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
        );
      });
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("native identity call failed");
}

/** A DEFINITIVE identity verdict — a host pin mismatch, a failed signature check,
 * the server explicitly denying us, or pairing demanded with no usable QR
 * challenge. Only these may surface as "Identity rejected" (terminal, no
 * auto-retry). Every other failure — a flaky native bridge call, a transport
 * gate closing the socket before the handshake, malformed traffic — is treated
 * as transient: drop the connection and reconnect (which also cycles to the
 * other known address). */
export class IdentityRejected extends Error {}
