import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import { adminSessions, adminUsers } from "../../src/infrastructure/db/schema.ts";
import { createAuthServiceForDatabase } from "../../src/modules/auth/service.ts";
import { requireAuthTestDatabase } from "./require-isolated-config.ts";

const url = requireAuthTestDatabase();

describe("admin auth with PostgreSQL", () => {
  const database = createDbClient(url),
    auth = createAuthServiceForDatabase(database.db),
    username = `auth-test-${crypto.randomUUID()}`;
  let userId: string;

  beforeAll(async () => {
    const passwordHash = await Bun.password.hash("test-only-password-which-is-long", {
        algorithm: "argon2id",
      }),
      [user] = await database.db
        .insert(adminUsers)
        .values({ username, passwordHash })
        .returning({ id: adminUsers.id });
    if (!user) {
      throw new Error("Expected inserted admin user");
    }
    userId = user.id;
  });

  afterAll(async () => {
    if (userId) {
      await database.db.delete(adminUsers).where(eq(adminUsers.id, userId));
    }
    await database.client.end();
  });

  test("persists opaque sessions, resolves identity, and revokes on logout", async () => {
    const result = await auth.login(username, "test-only-password-which-is-long", "127.0.0.1");
    expect(result.kind).toBe("success");
    if (result.kind !== "success") {
      throw new Error("Expected successful login");
    }
    expect(result.token).toHaveLength(43);
    expect(await auth.current(result.token)).toEqual({
      id: userId,
      username,
      role: "admin",
    });
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const [stored] = await database.db
      .select()
      .from(adminSessions)
      .where(eq(adminSessions.userId, userId));
    expect(stored?.tokenHash).not.toBe(result.token);
    await auth.logout(result.token);
    expect(await auth.current(result.token)).toBeNull();
  });

  test("rejects expired sessions and enforces the database singleton", async () => {
    const passwordHash = await Bun.password.hash("another-test-password-long-enough", {
      algorithm: "argon2id",
    });
    await expect(
      database.db
        .insert(adminUsers)
        .values({ username: `${username}-second`, passwordHash })
        .execute(),
    ).rejects.toThrow();

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const result = await auth.login(username, "test-only-password-which-is-long", "127.0.0.2");
    if (result.kind !== "success") {
      throw new Error("Expected successful login");
    }
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const [session] = await database.db
      .select()
      .from(adminSessions)
      .where(eq(adminSessions.userId, userId));
    if (!session) {
      throw new Error("Expected persisted admin session");
    }
    await database.db
      .update(adminSessions)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(adminSessions.id, session.id));
    expect(await auth.current(result.token)).toBeNull();
  });

  test("rejects bad passwords and locks an IP after eight failures", async () => {
    for (let i = 0; i < 8; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
      expect((await auth.login(username, "wrong-password", "192.0.2.17")).kind).toBe("invalid");
    }
    expect(
      (await auth.login(username, "test-only-password-which-is-long", "192.0.2.17")).kind,
    ).toBe("limited");
  });
});
