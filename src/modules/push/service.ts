import { createHash } from "node:crypto";
import type { PushRepository, PushSession } from "./repository.ts";

export interface FcmTokenCipher {
  encrypt: (token: string) => Promise<string>;
}

export interface FcmTokenDecryptor {
  decrypt: (ciphertext: string) => Promise<string>;
}

export interface PushActor {
  id: string;
  role: "admin" | "user";
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

// oxlint-disable-next-line one-var -- Validation helper remains private and separate from public validators.
const isSafeIdentifier = (value: string, maxLength: number) =>
  value.length > 0 &&
  value.length <= maxLength &&
  ![...value].some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127);

// oxlint-disable-next-line one-var -- Public validators retain distinct named contracts.
export const isValidFcmToken = (token: string) => isSafeIdentifier(token, 4096);

// oxlint-disable-next-line one-var -- Public validators retain distinct named contracts.
export const isValidDeviceId = (deviceId: string) => isSafeIdentifier(deviceId, 128);

export class PushService {
  constructor(
    private readonly repository: PushRepository,
    private readonly cipher: FcmTokenCipher,
  ) {}

  private async session(token: string, actor: PushActor): Promise<PushSession | null> {
    const id = await this.repository.findActiveSession(tokenHash(token), actor.role, new Date());
    return id ? { id, role: actor.role } : null;
  }

  async register(
    token: string,
    actor: PushActor,
    registration: { deviceId: string; fcmToken: string },
  ) {
    if (!isValidDeviceId(registration.deviceId) || !isValidFcmToken(registration.fcmToken)) {
      return { kind: "invalid" as const };
    }
    const session = await this.session(token, actor);
    if (!session) {
      return { kind: "unauthorized" as const };
    }
    await this.repository.register(
      session,
      registration.deviceId,
      await this.cipher.encrypt(registration.fcmToken),
    );
    return { kind: "registered" as const };
  }

  async unregister(token: string, actor: PushActor, deviceId: string) {
    if (!isValidDeviceId(deviceId)) {
      return { kind: "invalid" as const };
    }
    const session = await this.session(token, actor);
    if (!session) {
      return { kind: "unauthorized" as const };
    }
    await this.repository.unregister(session, deviceId);
    return { kind: "unregistered" as const };
  }
}
