export type PushSession = { role: "admin"; id: string } | { role: "user"; id: string };

export interface PushRepository {
  findActiveSession: (
    tokenHash: string,
    role: PushSession["role"],
    now: Date,
  ) => Promise<string | null>;
  register: (session: PushSession, deviceId: string, tokenCiphertext: string) => Promise<void>;
  unregister: (session: PushSession, deviceId: string) => Promise<void>;
}
