import { describe, expect, test } from "bun:test";
import { PushService } from "../../../src/modules/push/service.ts";

const session = { id: "session-id", role: "user" as const };

describe("PushService", () => {
  test("binds encrypted token registration to the authenticated active session", async () => {
    const writes: unknown[][] = [],
      service = new PushService(
        {
          findActiveSession: async (hash, role) => {
            expect(hash).toMatch(/^[a-f0-9]{64}$/);
            expect(role).toBe("user");
            return session.id;
          },
          register: async (...args) => {
            writes.push(args);
          },
          unregister: async () => {},
        },
        { encrypt: async (token) => `cipher:${token}` },
      );

    expect(
      await service.register(
        "a".repeat(43),
        { id: "user-id", role: "user" },
        { deviceId: "phone", fcmToken: "fcm-token" },
      ),
    ).toEqual({ kind: "registered" });
    expect(writes).toEqual([[session, "phone", "cipher:fcm-token"]]);
  });

  test("rejects expired/revoked sessions and malformed values before writing", async () => {
    let writes = 0;
    const service = new PushService(
      {
        findActiveSession: async () => null,
        register: async () => {
          writes += 1;
        },
        unregister: async () => {
          writes += 1;
        },
      },
      { encrypt: async (token) => token },
    );

    expect(
      await service.register(
        "a".repeat(43),
        { id: "user-id", role: "user" },
        { deviceId: "phone", fcmToken: "fcm-token" },
      ),
    ).toEqual({ kind: "unauthorized" });
    expect(
      await service.unregister("a".repeat(43), { id: "user-id", role: "user" }, "phone"),
    ).toEqual({ kind: "unauthorized" });
    expect(writes).toBe(0);
  });

  test("validates FCM tokens and device IDs with size and control-character bounds", async () => {
    const repository = {
      findActiveSession: async () => session.id,
      register: async () => {},
      unregister: async () => {},
    };
    // oxlint-disable-next-line one-var -- The repository fixture and service are separate test inputs.
    const service = new PushService(repository, { encrypt: async (token) => token });
    expect(
      await service.register(
        "a".repeat(43),
        { id: "user-id", role: "user" },
        { deviceId: "bad\nid", fcmToken: "token" },
      ),
    ).toEqual({ kind: "invalid" });
    expect(
      await service.register(
        "a".repeat(43),
        { id: "user-id", role: "user" },
        { deviceId: "phone", fcmToken: " " },
      ),
    ).toEqual({ kind: "invalid" });
    expect(
      await service.register(
        "a".repeat(43),
        { id: "user-id", role: "user" },
        { deviceId: "phone", fcmToken: "x".repeat(4097) },
      ),
    ).toEqual({ kind: "invalid" });
  });
});
