import { describe, expect, test } from "bun:test";
import type { createDbClient } from "../../../src/infrastructure/db/client.ts";
import { PostgresError } from "postgres";
import { PgAccessRepository } from "../../../src/modules/access/pg.ts";

const mockDb = (
  options: {
    inserted?: unknown[];
    selected?: unknown[];
    queryError?: Error;
    deleted?: unknown[];
  } = {},
) => {
  const { inserted = [], selected = [], queryError, deleted = [] } = options,
    calls: { method: string; args: unknown[] }[] = [],
    chain: Record<string, (...args: unknown[]) => unknown> = {};
  let deleting = false;
  for (const method of [
    "insert",
    "select",
    "delete",
    "update",
    "set",
    "values",
    "returning",
    "onConflictDoUpdate",
    "from",
    "where",
    "limit",
    "for",
    "transaction",
  ]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === "delete") {
        deleting = true;
      }
      if (method === "update") {
        deleting = false;
      }
      if (method === "returning") {
        return queryError
          ? Promise.reject(queryError)
          : Promise.resolve(deleting ? deleted : inserted);
      }
      if (method === "onConflictDoUpdate") {
        return queryError ? Promise.reject(queryError) : Promise.resolve();
      }
      if (method === "limit" || method === "for") {
        return Promise.resolve(selected);
      }
      if (method === "transaction") {
        return Promise.resolve((args[0] as (tx: typeof chain) => unknown)(chain));
      }
      return chain;
    };
  }
  return {
    db: chain as unknown as ReturnType<typeof createDbClient>["db"],
    calls,
  };
};

describe("PgAccessRepository", () => {
  test("creates a user and maps duplicate usernames to conflicts", async () => {
    const user = {
        id: "user-1",
        username: "sam",
        passwordHash: "hash",
        isActive: true,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      duplicate = new PostgresError({
        code: "23505",
        constraint_name: "app_users_username_unique",
      }),
      mock = mockDb({ inserted: [user] }),
      repository = new PgAccessRepository(mock.db);
    expect(await repository.createUser({ username: "sam", passwordHash: "hash" })).toEqual({
      kind: "created",
      user,
    });
    expect(mock.calls.find((call) => call.method === "values")?.args).toEqual([
      { username: "sam", passwordHash: "hash" },
    ]);
    expect(
      await new PgAccessRepository(mockDb({ queryError: duplicate }).db).createUser({
        username: "sam",
        passwordHash: "hash",
      }),
    ).toEqual({ kind: "conflict" });
    await expect(
      new PgAccessRepository(mockDb().db).createUser({ username: "sam", passwordHash: "hash" }),
    ).rejects.toThrow("Creating application user returned no row");
  });

  test("revokes grants idempotently and distinguishes a missing user", async () => {
    const grant = { userId: "user-1" },
      deletedMock = mockDb({ deleted: [grant] }),
      repository = new PgAccessRepository(deletedMock.db);
    expect(await repository.revokeNodePermission({ userId: "user-1", nodeId: "node-1" })).toEqual({
      kind: "revoked",
    });
    expect(deletedMock.calls.find((call) => call.method === "delete")?.args.length).toBe(1);

    expect(
      await new PgAccessRepository(
        mockDb({ selected: [{ id: "user-1" }] }).db,
      ).revokeNodePermission({
        userId: "user-1",
        nodeId: "node-1",
      }),
    ).toEqual({ kind: "revoked" });
    expect(
      await new PgAccessRepository(mockDb().db).revokeNodePermission({
        userId: "missing",
        nodeId: "node-1",
      }),
    ).toEqual({ kind: "not_found" });
  });

  test("disables users idempotently and distinguishes missing users", async () => {
    const mock = mockDb({ selected: [{ id: "user-1" }] }),
      repository = new PgAccessRepository(mock.db),
      missing = mockDb();
    expect(await repository.disableUser("user-1")).toEqual({ kind: "disabled" });
    expect(mock.calls.find((call) => call.method === "set")?.args).toEqual([{ isActive: false }]);
    expect(mock.calls.map(({ method }) => method)).toEqual([
      "transaction",
      "select",
      "from",
      "where",
      "for",
      "update",
      "set",
      "where",
      "delete",
      "where",
    ]);
    expect(await repository.disableUser("user-1")).toEqual({ kind: "disabled" });
    expect(await new PgAccessRepository(missing.db).disableUser("missing")).toEqual({
      kind: "not_found",
    });
    expect(missing.calls.map(({ method }) => method)).toEqual([
      "transaction",
      "select",
      "from",
      "where",
      "for",
    ]);
  });

  test("upserts a node grant and returns only recognized persisted permissions", async () => {
    const mock = mockDb({ selected: [{ permission: "write" }] }),
      repository = new PgAccessRepository(mock.db);
    expect(
      await repository.grantNodePermission({
        userId: "user-1",
        nodeId: "node-1",
        permission: "write",
      }),
    ).toEqual({ kind: "granted" });
    expect(mock.calls.find((call) => call.method === "values")?.args).toEqual([
      { userId: "user-1", nodeId: "node-1", permission: "write" },
    ]);
    expect(mock.calls.find((call) => call.method === "onConflictDoUpdate")?.args[0]).toMatchObject({
      set: { permission: "write" },
    });
    expect(await repository.getNodePermission({ userId: "user-1", nodeId: "node-1" })).toBe(
      "write",
    );
    expect(
      await new PgAccessRepository(
        mockDb({ selected: [{ permission: "invalid" }] }).db,
      ).getNodePermission({
        userId: "user-1",
        nodeId: "node-1",
      }),
    ).toBeNull();
    expect(
      await new PgAccessRepository(mockDb().db).getNodePermission({
        userId: "user-1",
        nodeId: "missing",
      }),
    ).toBeNull();
    expect(
      await Promise.all(
        [
          "node_permissions_user_id_app_users_id_fk",
          "node_permissions_node_id_nodes_node_id_fk",
        ].map((constraint) =>
          new PgAccessRepository(
            mockDb({
              queryError: new PostgresError({ code: "23503", constraint_name: constraint }),
            }).db,
          ).grantNodePermission({ userId: "missing", nodeId: "missing", permission: "read" }),
        ),
      ),
    ).toEqual([{ kind: "not_found" }, { kind: "not_found" }]);
    await expect(
      new PgAccessRepository(
        mockDb({ queryError: new PostgresError({ code: "23503", constraint_name: "other_fk" }) })
          .db,
      ).grantNodePermission({ userId: "missing", nodeId: "missing", permission: "read" }),
    ).rejects.toBeInstanceOf(PostgresError);
  });

  test("lists users with node permissions and skips unrecognized permissions", async () => {
    const responses = [
        [
          {
            id: "u1",
            username: "operator",
            isActive: true,
            createdAt: new Date("2026-12-08T10:00:00Z"),
          },
          {
            id: "u2",
            username: "viewer",
            isActive: false,
            createdAt: new Date("2026-12-08T10:05:00Z"),
          },
        ],
        [
          { userId: "u1", nodeId: "kho_A_01", permission: "write" },
          { userId: "u1", nodeId: "kho_A_02", permission: "invalid" },
        ],
      ],
      chain: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ["select", "from"]) {
      chain[method] = () => chain;
    }
    chain.orderBy = () => Promise.resolve(responses.shift() ?? []);
    expect(
      await new PgAccessRepository(
        chain as unknown as ReturnType<typeof createDbClient>["db"],
      ).listUsers(),
    ).toEqual([
      {
        id: "u1",
        username: "operator",
        isActive: true,
        createdAt: new Date("2026-12-08T10:00:00Z"),
        permissions: [{ nodeId: "kho_A_01", permission: "write" }],
      },
      {
        id: "u2",
        username: "viewer",
        isActive: false,
        createdAt: new Date("2026-12-08T10:05:00Z"),
        permissions: [],
      },
    ]);
  });
});
