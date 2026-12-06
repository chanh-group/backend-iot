import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  adminSessions,
  adminUsers,
  appUsers,
  nodePermissions,
  nodes,
  userSessions,
} from "../../src/infrastructure/db/schema.ts";
import { createApp } from "../../src/app.ts";
import { AlertsService } from "../../src/modules/alerts/service.ts";
import { PgAlertsRepository } from "../../src/modules/alerts/pg.ts";
import { PgNodesRepository } from "../../src/modules/nodes/pg.ts";
import { NodesService } from "../../src/modules/nodes/service.ts";
import { AuthPg } from "../../src/modules/auth/pg.ts";
import type { AuthRepository } from "../../src/modules/auth/repository.ts";
import { AuthService, createAuthServiceForDatabase } from "../../src/modules/auth/service.ts";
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

  test("authenticates real Bearer sessions across HTTP auth, nodes, and alerts routes", async () => {
    const login = await auth.login(username, "test-only-password-which-is-long", "127.0.0.9");
    if (login.kind !== "success") {
      throw new Error("Expected a successful isolated native API login");
    }
    // oxlint-disable-next-line one-var -- Build an isolated HTTP app after creating a persisted session.
    const application = createApp(
        auth,
        new NodesService(new PgNodesRepository(database.db)),
        "http://localhost",
        false,
        undefined,
        new AlertsService(new PgAlertsRepository(database.db)),
      ),
      server = application.listen(0),
      port = server.server?.port;
    try {
      if (port === undefined) {
        throw new Error("Expected isolated HTTP test server to listen");
      }
      const headers = { authorization: `Bearer ${login.token}` },
        [me, nodeList, alertList] = await Promise.all([
          fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers }),
          fetch(`http://127.0.0.1:${port}/api/nodes`, { headers }),
          fetch(`http://127.0.0.1:${port}/api/alerts`, { headers }),
        ]);
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({
        user: { id: userId, username, role: "admin" },
      });
      expect(nodeList.status).toBe(200);
      expect(alertList.status).toBe(200);
      for (const response of [me, nodeList, alertList]) {
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
      expect(
        (
          await fetch(`http://127.0.0.1:${port}/api/auth/me`, {
            headers: { ...headers, origin: "http://localhost" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`http://127.0.0.1:${port}/api/nodes`, {
            headers: { ...headers, cookie: "session=ambiguous" },
          })
        ).status,
      ).toBe(403);
    } finally {
      server.stop(true);
      await auth.logout(login.token);
    }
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

  test("creates user accounts, grants node permissions, and invalidates disabled-user sessions", async () => {
    const appUsername = `auth-user-${crypto.randomUUID()}`,
      nodeId = `auth-node-${crypto.randomUUID()}`,
      created = await auth.createUser(
        { id: userId, role: "admin" },
        appUsername,
        "test-user-password-long-enough",
      );
    expect(created.kind).toBe("created");
    if (created.kind !== "created") {
      throw new Error("Expected created user");
    }
    // oxlint-disable-next-line one-var -- Use the narrowed create result before dependent cleanup setup.
    const appUserId = created.user.id;
    await database.db.insert(nodes).values({ nodeId });
    try {
      const grant = await auth.grantNodePermission(
        { id: userId, role: "admin" },
        { userId: appUserId, nodeId, permission: "write" },
      );
      expect(grant.kind).toBe("granted");
      // oxlint-disable-next-line one-var -- Login follows the persisted permission grant.
      const login = await auth.login(appUsername, "test-user-password-long-enough", "127.0.0.3");
      expect(login.kind).toBe("success");
      if (login.kind !== "success") {
        throw new Error("Expected successful user login");
      }
      expect(login.user.role).toBe("user");
      expect(await auth.current(login.token)).toEqual({
        id: appUserId,
        username: appUsername,
        role: "user",
      });
      expect(await auth.hasNodePermission(login.user, nodeId, "read")).toBe(true);
      expect(await auth.hasNodePermission(login.user, nodeId, "write")).toBe(true);
      // oxlint-disable-next-line one-var -- Revoke is performed after checking both permission levels.
      const revoked = await auth.revokeNodePermission(
        { id: userId, role: "admin" },
        appUserId,
        nodeId,
      );
      expect(revoked.kind).toBe("revoked");
      expect(await auth.hasNodePermission(login.user, nodeId, "read")).toBe(false);
      // oxlint-disable-next-line one-var -- Inspect the persisted session after user login.
      const [storedSession] = await database.db
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, appUserId));
      expect(storedSession?.tokenHash).not.toBe(login.token);
      expect(await auth.disableUser({ id: userId, role: "admin" }, appUserId)).toEqual({
        kind: "disabled",
      });
      expect(await auth.current(login.token)).toBeNull();
      expect(
        (await auth.login(appUsername, "test-user-password-long-enough", "127.0.0.4")).kind,
      ).toBe("invalid");
      await auth.logout(login.token);
    } finally {
      await database.db.delete(userSessions).where(eq(userSessions.userId, appUserId));
      await database.db.delete(nodePermissions).where(eq(nodePermissions.userId, appUserId));
      await database.db.delete(appUsers).where(eq(appUsers.id, appUserId));
      await database.db.delete(nodes).where(eq(nodes.nodeId, nodeId));
    }
  });

  test("does not issue a session when disable commits after password lookup", async () => {
    const raceUsername = `auth-race-${crypto.randomUUID()}`,
      created = await auth.createUser(
        { id: userId, role: "admin" },
        raceUsername,
        "test-user-password-long-enough",
      );
    expect(created.kind).toBe("created");
    if (created.kind !== "created") {
      throw new Error("Expected created race-test user");
    }
    // oxlint-disable-next-line one-var -- Use the narrowed user result after the create assertion.
    const raceUserId = created.user.id,
      repository = new AuthPg(database.db);
    let releaseLookup!: () => void, signalLookup!: () => void;
    // oxlint-disable-next-line one-var -- Deferred barriers coordinate the deterministic race scenario.
    const lookupGate = new Promise<void>((resolve) => {
        releaseLookup = resolve;
      }),
      lookupReached = new Promise<void>((resolve) => {
        signalLookup = resolve;
      }),
      raceRepository: AuthRepository = {
        findUser: async (candidate) => {
          const user = await repository.findUser(candidate);
          if (candidate === raceUsername) {
            signalLookup();
            await lookupGate;
          }
          return user;
        },
        removeExpiredSessions: (now) => repository.removeExpiredSessions(now),
        createSession: (user, tokenHash, expiresAt) =>
          repository.createSession(user, tokenHash, expiresAt),
        findActiveSessionUser: (tokenHash, now) => repository.findActiveSessionUser(tokenHash, now),
        deleteSession: (tokenHash) => repository.deleteSession(tokenHash),
      },
      raceAuth = new AuthService(raceRepository);
    try {
      const login = raceAuth.login(raceUsername, "test-user-password-long-enough", "127.0.0.5");
      await lookupReached;
      // oxlint-disable-next-line one-var -- Disable follows the proven active-user lookup barrier.
      const disabled = await auth.disableUser({ id: userId, role: "admin" }, raceUserId);
      releaseLookup();
      expect(disabled.kind).toBe("disabled");
      expect((await login).kind).toBe("invalid");
      // oxlint-disable-next-line one-var -- Inspect persisted sessions after the raced login completes.
      const sessions = await database.db
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, raceUserId));
      expect(sessions).toHaveLength(0);
    } finally {
      releaseLookup();
      await database.db.delete(userSessions).where(eq(userSessions.userId, raceUserId));
      await database.db.delete(appUsers).where(eq(appUsers.id, raceUserId));
    }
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
