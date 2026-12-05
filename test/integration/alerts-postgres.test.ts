import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import { adminUsers, alerts, nodes } from "../../src/infrastructure/db/schema.ts";
import { PgAlertsRepository } from "../../src/modules/alerts/pg.ts";
import { requireDataTestDatabase } from "./require-isolated-config.ts";

const databaseUrl = requireDataTestDatabase();

describe("alerts repository PostgreSQL", () => {
  const database = createDbClient(databaseUrl),
    repository = new PgAlertsRepository(database.db),
    nodeId = `alerts-repository-${crypto.randomUUID()}`,
    adminUsername = `alerts-repository-${crypto.randomUUID()}`,
    alertIds: [string, string, string, string, string, string, string] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ],
    start = new Date("2026-04-05T06:07:08.000Z");
  let adminId: string;

  beforeAll(async () => {
    const [admin] = await database.db
      .insert(adminUsers)
      .values({ username: adminUsername, passwordHash: "integration-test-hash" })
      .returning({ id: adminUsers.id });
    if (!admin) {
      throw new Error("Expected inserted integration admin");
    }
    adminId = admin.id;
    await database.db.insert(nodes).values({ nodeId });
    await database.db.insert(alerts).values([
      {
        id: alertIds[0],
        nodeId,
        type: "humidity_high",
        value: 81,
        status: "open",
        createdAt: start,
      },
      {
        id: alertIds[1],
        nodeId,
        type: "gas_high",
        value: 1501,
        status: "ack",
        createdAt: new Date(start.getTime() + 1_000),
        acknowledgedAt: start,
        acknowledgedBy: adminId,
      },
      {
        id: alertIds[2],
        nodeId,
        type: "temperature_high",
        value: 46,
        status: "resolved",
        createdAt: new Date(start.getTime() + 2_000),
        resolvedAt: new Date(start.getTime() + 3_000),
      },
      {
        id: alertIds[3],
        nodeId,
        type: "sensor_error",
        value: 82,
        status: "open",
        createdAt: new Date(start.getTime() + 4_000),
      },
      {
        id: alertIds[4],
        nodeId,
        type: "offline",
        value: 1,
        status: "open",
        createdAt: new Date(start.getTime() + 5_000),
      },
      {
        id: alertIds[5],
        nodeId,
        type: "sensor_error",
        value: 1,
        status: "resolved",
        createdAt: sql`'2026-04-05T06:07:18.000100Z'::timestamptz`,
      },
      {
        id: alertIds[6],
        nodeId,
        type: "offline",
        value: 1,
        status: "resolved",
        createdAt: sql`'2026-04-05T06:07:18.000200Z'::timestamptz`,
      },
    ]);
  });

  afterAll(async () => {
    await database.db.delete(alerts).where(eq(alerts.nodeId, nodeId));
    await database.db.delete(nodes).where(eq(nodes.nodeId, nodeId));
    if (adminId) {
      await database.db.delete(adminUsers).where(eq(adminUsers.id, adminId));
    }
    await database.client.end();
  });

  test("lists newest first with optional filters, half-open bounds, keyset cursor, and exact limit", async () => {
    const all = await repository.list({ nodeId, limit: 2 });
    expect(all).toHaveLength(2);
    expect(all.map((alert) => alert.id)).toEqual([alertIds[6], alertIds[5]]);

    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const [first] = await repository.list({ nodeId, limit: 1 });
    if (!first) {
      throw new Error("Expected first alert page row");
    }
    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const next = await repository.list({
      nodeId,
      limit: 10,
      cursor: { createdAt: first.cursorCreatedAt, id: first.id },
    });
    expect(next.map((alert) => alert.id)).toEqual([
      alertIds[5],
      alertIds[4],
      alertIds[3],
      alertIds[2],
      alertIds[1],
      alertIds[0],
    ]);

    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const bounded = await repository.list({
      nodeId,
      from: new Date(start.getTime() + 1_000),
      to: new Date(start.getTime() + 2_000),
      limit: 10,
    });
    expect(bounded.map((alert) => alert.id)).toEqual([alertIds[1]]);
    expect(await repository.list({ nodeId, status: "ack", limit: 10 })).toHaveLength(1);
  });

  test("preserves PostgreSQL microseconds across adjacent cursor pages", async () => {
    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const [first] = await repository.list({ nodeId, status: "resolved", limit: 1 });
    if (!first) {
      throw new Error("Expected first microsecond alert row");
    }
    expect(first.id).toBe(alertIds[6]);
    expect(first.createdAt.toISOString()).toBe("2026-04-05T06:07:18.000Z");
    expect(first.cursorCreatedAt).toBe("2026-04-05T06:07:18.000200Z");

    // oxlint-disable-next-line one-var -- The next page uses the exact timestamp selected from PostgreSQL.
    const next = await repository.list({
      nodeId,
      status: "resolved",
      limit: 10,
      cursor: { createdAt: first.cursorCreatedAt, id: first.id },
    });
    expect(next[0]?.id).toBe(alertIds[5]);
    expect(next[0]?.cursorCreatedAt).toBe("2026-04-05T06:07:18.000100Z");
  });

  test("acknowledges open once, preserves ack and resolved rows, and returns null when missing", async () => {
    const acknowledged = await repository.acknowledge(alertIds[0]!, adminId);
    expect(acknowledged?.status).toBe("ack");
    expect(acknowledged?.acknowledgedBy).toBe(adminId);
    expect(acknowledged?.acknowledgedAt).toBeInstanceOf(Date);

    // oxlint-disable-next-line one-var -- Separate declarations preserve the first/retry ACK assertions.
    const repeated = await repository.acknowledge(alertIds[0]!, adminId);
    expect(repeated).toEqual(acknowledged);
    expect(await repository.acknowledge(alertIds[1]!, adminId)).toMatchObject({
      status: "ack",
      acknowledgedBy: adminId,
      acknowledgedAt: start,
    });
    expect(await repository.acknowledge(alertIds[2]!, adminId)).toMatchObject({
      status: "resolved",
      resolvedAt: new Date(start.getTime() + 3_000),
    });
    expect(await repository.acknowledge(crypto.randomUUID(), adminId)).toBeNull();
  });

  test("concurrent acknowledgement and resolution never resurrect a resolved alert", async () => {
    const raceId = alertIds[3]!;
    await Promise.all([
      repository.acknowledge(raceId, adminId),
      database.db
        .update(alerts)
        .set({ status: "resolved", resolvedAt: new Date() })
        .where(and(eq(alerts.id, raceId), inArray(alerts.status, ["open", "ack"])))
        .returning(),
    ]);
    // oxlint-disable-next-line one-var -- Read the final state only after both concurrent operations settle.
    const [final] = await database.db.select().from(alerts).where(eq(alerts.id, raceId));
    expect(final?.status).toBe("resolved");
    expect((await repository.acknowledge(raceId, adminId))?.status).toBe("resolved");
  });
});
