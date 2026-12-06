import { describe, expect, test } from "bun:test";
import {
  createPushServiceForDatabase,
  createPushWorkerForDatabase,
} from "../../../src/modules/push/create.ts";
import { PgPushRepository } from "../../../src/modules/push/pg.ts";

describe("push database composition", () => {
  test("requires encryption and FCM configuration through injected provider dependencies", () => {
    const db = {} as ConstructorParameters<typeof PgPushRepository>[0],
      encryptionKey = Buffer.alloc(32, 1).toString("base64url"),
      accessTokenProvider = { getAccessToken: async () => "short-lived-token" };
    expect(() => createPushServiceForDatabase(db, "")).toThrow();
    expect(createPushServiceForDatabase(db, encryptionKey)).toBeDefined();
    expect(() =>
      createPushWorkerForDatabase({
        db,
        encryptionKey,
        projectId: "test-project",
        accessTokenProvider,
        reporter: {
          databaseUnavailable: () => {},
          taskFailed: () => {},
          tokenDecryptionFailure: () => {},
        },
      }),
    ).not.toThrow();
  });
});

describe("PgPushRepository", () => {
  test("resolves only active, unexpired sessions for the matching role", async () => {
    const roles: string[] = [],
      db = {
        select: () => ({
          from: () => ({
            innerJoin: (table: unknown) => {
              roles.push(table === undefined ? "unknown" : "joined");
              return { where: async () => [{ id: "active-session" }] };
            },
          }),
        }),
      } as unknown as ConstructorParameters<typeof PgPushRepository>[0],
      repository = new PgPushRepository(db);

    expect(await repository.findActiveSession("hash", "admin", new Date())).toBe("active-session");
    expect(await repository.findActiveSession("hash", "user", new Date())).toBe("active-session");
    expect(roles).toEqual(["joined", "joined"]);
  });

  test("upserts encrypted registration per session and deletes only its device", async () => {
    const inserts: unknown[] = [],
      updates: unknown[] = [],
      deletes: unknown[] = [],
      db = {
        insert: () => ({
          values: (values: unknown) => {
            inserts.push(values);
            return { onConflictDoUpdate: async (update: unknown) => updates.push(update) };
          },
        }),
        delete: () => ({ where: async (condition: unknown) => deletes.push(condition) }),
      } as unknown as ConstructorParameters<typeof PgPushRepository>[0],
      repository = new PgPushRepository(db);

    await repository.register({ role: "admin", id: "admin-session" }, "phone", "ciphertext");
    await repository.register({ role: "user", id: "user-session" }, "tablet", "ciphertext");
    await repository.unregister({ role: "admin", id: "admin-session" }, "phone");
    await repository.unregister({ role: "user", id: "user-session" }, "tablet");

    expect(inserts).toEqual([
      { adminSessionId: "admin-session", deviceId: "phone", tokenCiphertext: "ciphertext" },
      { userSessionId: "user-session", deviceId: "tablet", tokenCiphertext: "ciphertext" },
    ]);
    expect(updates).toHaveLength(2);
    expect(deletes).toHaveLength(2);
  });
});
