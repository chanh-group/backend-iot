import { describe, expect, test } from "bun:test";
import { AuthPg } from "../../../src/modules/auth/pg.ts";
import * as schema from "../../../src/infrastructure/db/schema.ts";

const createDb = (user: object, appUserRecord?: object) => {
  const calls: unknown[][] = [],
    makeChain = (joined = false, applicationUser = false) => ({
      from: (...args: unknown[]) => (
        calls.push(args),
        makeChain(joined, args[0] === schema.appUsers)
      ),
      where: (...args: unknown[]) => (calls.push(args), makeChain(joined, applicationUser)),
      limit: async (...args: unknown[]) => {
        calls.push(args);
        if (applicationUser) {
          return appUserRecord ? [appUserRecord] : [];
        }
        return joined ? [{ id: "admin-id", username: "admin", active: true }] : [user];
      },
      innerJoin: (...args: unknown[]) => (calls.push(args), makeChain(true)),
      values: (...args: unknown[]) => (calls.push(args), Promise.resolve()),
    }),
    chain = makeChain();
  return {
    calls,
    db: {
      select: (...args: unknown[]) => (calls.push(args), chain),
      delete: (...args: unknown[]) => (
        calls.push(args),
        {
          where: (...whereArgs: unknown[]) => (calls.push(whereArgs), Promise.resolve()),
        }
      ),
      insert: (...args: unknown[]) => (calls.push(args), chain),
      transaction: async (callback: (tx: never) => Promise<unknown>) =>
        callback({
          select: (...args: unknown[]) => {
            calls.push(args);
            const query = {
              from: (...fromArgs: unknown[]) => (
                calls.push(fromArgs),
                {
                  where: (...whereArgs: unknown[]) => (
                    calls.push(whereArgs),
                    {
                      for: async (...lockArgs: unknown[]) => (
                        calls.push(lockArgs),
                        [{ id: "admin-id" }]
                      ),
                    }
                  ),
                }
              ),
            };
            return query;
          },
          insert: (...args: unknown[]) => (
            calls.push(args),
            { values: (...valueArgs: unknown[]) => (calls.push(valueArgs), Promise.resolve()) }
          ),
        } as never),
    } as never,
  };
};

describe("AuthPg", () => {
  test("queries users and active sessions and writes/revokes sessions", async () => {
    const adminUser: typeof schema.adminUsers.$inferSelect = {
        id: "admin-id",
        username: "admin",
        singleton: true,
        passwordHash: "hash",
        active: true,
        createdAt: new Date(),
      },
      { db, calls } = createDb(adminUser),
      repository = new AuthPg(db);

    expect(await repository.findUser("admin")).toEqual({ ...adminUser, role: "admin" });
    await repository.removeExpiredSessions(new Date());
    expect(
      await repository.createSession(
        { id: "admin-id", username: "admin", active: true, passwordHash: "hash", role: "admin" },
        "hashed-token",
        new Date(),
      ),
    ).toBe(true);
    expect(await repository.findActiveSessionUser("hashed-token", new Date())).toEqual({
      id: "admin-id",
      username: "admin",
      active: true,
      role: "admin",
    });
    await repository.deleteSession("hashed-token");

    expect(calls.length).toBeGreaterThan(10);
  });

  test("locks the active account row before creating a session", async () => {
    let activeAdmin = true,
      activeUser = true;
    const lockModes: string[] = [],
      insertTables: unknown[] = [],
      makeQuery = () => {
        let table: unknown;
        const query = {
          from: (input: unknown) => ((table = input), query),
          where: () => query,
          for: async (mode: string) => {
            lockModes.push(mode);
            const active = table === schema.appUsers ? activeUser : activeAdmin;
            return active ? [{ id: "account-id" }] : [];
          },
        };
        return query;
      },
      tx = {
        select: () => makeQuery(),
        insert: (table: unknown) => {
          insertTables.push(table);
          return { values: async () => {} };
        },
      },
      repository = new AuthPg({
        transaction: async (callback: (transaction: never) => Promise<unknown>) =>
          callback(tx as never),
      } as never),
      user: Parameters<typeof repository.createSession>[0] = {
        id: "account-id",
        username: "user",
        passwordHash: "hash",
        active: true,
        role: "user",
      };
    expect(await repository.createSession(user, "hash-1", new Date())).toBe(true);
    activeUser = false;
    expect(await repository.createSession(user, "hash-2", new Date())).toBe(false);
    expect(await repository.createSession({ ...user, role: "admin" }, "hash-3", new Date())).toBe(
      true,
    );
    activeAdmin = false;
    expect(await repository.createSession({ ...user, role: "admin" }, "hash-4", new Date())).toBe(
      false,
    );
    expect(lockModes).toEqual(["update", "update", "update", "update"]);
    expect(insertTables).toEqual([schema.userSessions, schema.adminSessions]);
  });

  test("rejects usernames present in both legacy admin and application-user tables", async () => {
    const admin = {
        id: "admin-id",
        username: "shared-name",
        singleton: true,
        passwordHash: "admin-hash",
        active: true,
        createdAt: new Date(),
      },
      user = {
        id: "user-id",
        username: "shared-name",
        passwordHash: "user-hash",
        isActive: true,
        createdAt: new Date(),
      },
      { db } = createDb(admin, user),
      repository = new AuthPg(db);
    expect(await repository.findUser("shared-name")).toBeUndefined();
  });

  test("returns null when an active session has no matching user", async () => {
    const chain = {
        from: () => chain,
        where: () => chain,
        limit: async () => [],
        innerJoin: () => chain,
      },
      repository = new AuthPg({
        select: () => chain,
      } as never);
    expect(await repository.findActiveSessionUser("missing", new Date())).toBeNull();
  });
});
