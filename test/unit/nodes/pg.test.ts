import { describe, expect, test } from "bun:test";
import { PostgresError } from "postgres";
import { PgNodesRepository } from "../../../src/modules/nodes/pg.ts";
import type { createDbClient } from "../../../src/infrastructure/db/client.ts";

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function mockDb(selectRows: unknown[] = []) {
  const calls: string[] = [],
    chain: Record<string, (...args: unknown[]) => unknown> = {};
  for (const method of [
    "select",
    "from",
    "as",
    "leftJoin",
    "innerJoin",
    "where",
    "orderBy",
    "limit",
  ]) {
    chain[method] = (..._args: unknown[]) => {
      calls.push(method);
      if (method === "limit") {
        return Promise.resolve(selectRows);
      }
      if (method === "where" && calls.includes("leftJoin")) {
        return Promise.resolve(selectRows);
      }
      return chain;
    };
  }
  return {
    db: chain as unknown as ReturnType<typeof createDbClient>["db"],
    calls,
  };
}

describe("PgNodesRepository", () => {
  test("creates nodes, maps duplicate IDs to conflicts, and updates existing nodes", async () => {
    const node = {
        nodeId: "n1",
        name: null,
        location: null,
        isActive: true,
        lastSeenAt: null,
      },
      insertDb = (rows: unknown[], failure?: unknown) =>
        ({
          insert: () => ({
            values: () => ({
              returning: async () => {
                if (failure) {
                  throw failure;
                }
                return rows;
              },
            }),
          }),
        }) as unknown as ReturnType<typeof createDbClient>["db"],
      duplicate = Object.assign(new PostgresError("duplicate"), {
        code: "23505",
        constraint_name: "nodes_pkey",
      });

    expect(await new PgNodesRepository(insertDb([node])).create(node)).toEqual(node);
    expect(await new PgNodesRepository(insertDb([], duplicate)).create(node)).toBeNull();

    let updateInput: unknown;
    // oxlint-disable-next-line one-var -- Keep the focused update query mock separate from assertions.
    const updateDb = {
      update: () => ({
        set: (input: unknown) => {
          updateInput = input;
          return { where: () => ({ returning: async () => [node] }) };
        },
      }),
    } as unknown as ReturnType<typeof createDbClient>["db"];
    expect(await new PgNodesRepository(updateDb).update("n1", { isActive: false })).toEqual(node);
    expect(updateInput).toEqual({ isActive: false });

    // oxlint-disable-next-line one-var -- Keep the not-found query mock independent from the successful mock.
    const missingDb = {
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
    } as unknown as ReturnType<typeof createDbClient>["db"];
    expect(await new PgNodesRepository(missingDb).update("missing", { name: "x" })).toBeNull();
  });

  test("lists only active nodes and preserves missing latest values", async () => {
    const mock = mockDb([
        {
          nodeId: "n1",
          isActive: true,
          name: null,
          location: null,
          lastSeenAt: null,
          reading: { id: null },
        },
        {
          nodeId: "n2",
          isActive: true,
          name: "Node 2",
          location: null,
          lastSeenAt: null,
          reading: {
            id: 9007199254740993n,
            nodeId: "n2",
            temperature: 1,
            humidity: 2,
            gas: 3,
            fan: 0,
            buzzer: 0,
            mode: "auto",
            state: "NORMAL",
            sensorOk: true,
            rssi: -60,
            uptime: 1,
            receivedAt: "2026-01-01T00:00:00.123456Z",
          },
        },
      ]),
      repository = new PgNodesRepository(mock.db);
    expect(await repository.list()).toEqual([
      {
        nodeId: "n1",
        isActive: true,
        name: null,
        location: null,
        lastSeenAt: null,
        latest: null,
      },
      {
        nodeId: "n2",
        isActive: true,
        name: "Node 2",
        location: null,
        lastSeenAt: null,
        latest: {
          id: 9007199254740993n,
          nodeId: "n2",
          temperature: 1,
          humidity: 2,
          gas: 3,
          fan: 0,
          buzzer: 0,
          mode: "auto",
          state: "NORMAL",
          sensorOk: true,
          rssi: -60,
          uptime: 1,
          receivedAt: "2026-01-01T00:00:00.123456Z",
        },
      },
    ]);
    expect(mock.calls).toContain("leftJoin");
    expect(mock.calls).toContain("where");
  });

  test("returns latest reading or null without coercing bigint IDs", async () => {
    const id = 9007199254740993n,
      row = {
        id,
        receivedAt: "2026-01-01T00:00:00.123456Z",
        nodeId: "n1",
        temperature: 1,
        humidity: 1,
        gas: 1,
        fan: 0,
        buzzer: 0,
        mode: "auto",
        state: "NORMAL",
        sensorOk: true,
        rssi: -60,
        uptime: 1,
      };
    expect(await new PgNodesRepository(mockDb([{ reading: row }]).db).latest("n1")).toBe(row);
    expect(await new PgNodesRepository(mockDb([]).db).latest("n1")).toBeNull();
  });

  test("limits history results using receivedAt/id cursor keyset query", async () => {
    const id = 9007199254740993n,
      mock = mockDb([]);
    await new PgNodesRepository(mock.db).history(
      "n1",
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-01-02T00:00:00Z"),
      25,
      { receivedAt: "2026-01-01T12:00:00.000000Z", id },
    );
    expect(mock.calls).toContain("innerJoin");
    expect(mock.calls).toContain("orderBy");
    expect(mock.calls).toContain("limit");
    await new PgNodesRepository(mockDb([]).db).history(
      "n1",
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-01-02T00:00:00Z"),
      25,
    );
  });

  test("exists checks active nodes", async () => {
    const mock = mockDb([{ nodeId: "n1" }]);
    expect(await new PgNodesRepository(mock.db).exists("n1")).toBe(true);
    expect(await new PgNodesRepository(mockDb([]).db).exists("inactive")).toBe(false);
    expect(mock.calls).toContain("where");
  });
});
