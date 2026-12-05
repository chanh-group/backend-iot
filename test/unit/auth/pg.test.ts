import { describe, expect, test } from "bun:test";
import { AuthPg } from "../../../src/modules/auth/pg.ts";
import * as schema from "../../../src/infrastructure/db/schema.ts";

const createDb = (user: object) => {
  const calls: unknown[][] = [];
  const makeChain = (joined = false) => ({
    from: (...args: unknown[]) => (calls.push(args), makeChain(joined)),
    where: (...args: unknown[]) => (calls.push(args), makeChain(joined)),
    limit: async (...args: unknown[]) => {
      calls.push(args);
      return joined ? [{ user }] : [user];
    },
    innerJoin: (...args: unknown[]) => (calls.push(args), makeChain(true)),
    values: (...args: unknown[]) => (calls.push(args), Promise.resolve()),
  });
  const chain = makeChain();
  return {
    calls,
    db: {
      select: (...args: unknown[]) => (calls.push(args), chain),
      delete: (...args: unknown[]) => (
        calls.push(args),
        {
          where: (...whereArgs: unknown[]) => (
            calls.push(whereArgs),
            Promise.resolve()
          ),
        }
      ),
      insert: (...args: unknown[]) => (calls.push(args), chain),
    } as never,
  };
};

describe("AuthPg", () => {
  test("queries users and active sessions and writes/revokes sessions", async () => {
    const user: typeof schema.adminUsers.$inferSelect = {
      id: "admin-id",
      username: "admin",
      singleton: true,
      passwordHash: "hash",
      active: true,
      createdAt: new Date(),
    };
    const { db, calls } = createDb(user);
    const repository = new AuthPg(db);

    expect(await repository.findUser("admin")).toEqual(user);
    await repository.removeExpiredSessions(new Date());
    await repository.createSession("admin-id", "hashed-token", new Date());
    expect(
      await repository.findActiveSessionUser("hashed-token", new Date()),
    ).toEqual(user);
    await repository.deleteSession("hashed-token");

    expect(calls.length).toBeGreaterThan(10);
  });

  test("returns null when an active session has no matching user", async () => {
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () => [],
      innerJoin: () => chain,
    };
    const repository = new AuthPg({
      select: () => chain,
    } as never);
    expect(
      await repository.findActiveSessionUser("missing", new Date()),
    ).toBeNull();
  });
});
