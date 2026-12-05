import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import { nodes, readings } from "../../src/infrastructure/db/schema.ts";
import { PgNodesRepository } from "../../src/modules/nodes/pg.ts";

const databaseUrl = Bun.env.TEST_DATABASE_URL;
const isolated =
  Bun.env.TEST_DATABASE_ISOLATED === "true" &&
  Bun.env.TEST_DATABASE_MIGRATED === "true" &&
  databaseUrl &&
  new URL(databaseUrl).pathname.slice(1).endsWith("_test");

describe.skipIf(!isolated)("node repository PostgreSQL", () => {
  const dbClient = createDbClient(databaseUrl!);
  const repository = new PgNodesRepository(dbClient.db);
  const activeId = `repository-active-${crypto.randomUUID()}`;
  const inactiveId = `repository-inactive-${crypto.randomUUID()}`;
  const baseTime = new Date("2026-01-02T03:04:05.000Z");

  beforeAll(async () => {
    await dbClient.db.insert(nodes).values([
      { nodeId: activeId, isActive: true },
      { nodeId: inactiveId, isActive: false },
    ]);
    const reading = (
      nodeId: string,
      temperature: number,
      receivedAt: Date | ReturnType<typeof sql>,
    ) => ({
      nodeId,
      temperature,
      humidity: 1,
      gas: 1,
      fan: 0,
      buzzer: 0,
      mode: "auto",
      state: "NORMAL",
      sensorOk: true,
      rssi: -60,
      uptime: temperature,
      receivedAt,
    });
    await dbClient.db
      .insert(readings)
      .values([
        reading(activeId, 1, sql`'2026-01-02T03:04:05.000400Z'::timestamptz`),
        reading(activeId, 2, sql`'2026-01-02T03:04:05.000500Z'::timestamptz`),
        reading(inactiveId, 9, sql`'2026-01-02T03:04:06.000500Z'::timestamptz`),
      ]);
  });

  afterAll(async () => {
    await dbClient.db.delete(readings).where(eq(readings.nodeId, activeId));
    await dbClient.db.delete(readings).where(eq(readings.nodeId, inactiveId));
    await dbClient.db.delete(nodes).where(eq(nodes.nodeId, activeId));
    await dbClient.db.delete(nodes).where(eq(nodes.nodeId, inactiveId));
    await dbClient.client.end();
  });

  test("lists active nodes with latest and pages same-timestamp history by bigint id", async () => {
    const list = await repository.list();
    expect(list.some((node) => node.nodeId === inactiveId)).toBe(false);
    const listedLatest = list.find((node) => node.nodeId === activeId)?.latest;
    expect(listedLatest?.temperature).toBe(2);
    expect(listedLatest?.receivedAt).toBe("2026-01-02T03:04:05.000500Z");
    expect(list.find((node) => node.nodeId === inactiveId)).toBeUndefined();

    const latest = await repository.latest(activeId);
    expect(latest?.temperature).toBe(2);
    expect(latest?.receivedAt).toBe("2026-01-02T03:04:05.000500Z");
    expect(await repository.latest(inactiveId)).toBeNull();
    expect(typeof latest?.id).toBe("bigint");
    const page = await repository.history(
      activeId,
      baseTime,
      new Date(baseTime.getTime() + 2000),
      1,
    );
    expect(page.map((row) => row.temperature)).toEqual([2]);
    expect(page[0]!.receivedAt).toBe("2026-01-02T03:04:05.000500Z");
    const next = await repository.history(
      activeId,
      baseTime,
      new Date(baseTime.getTime() + 2000),
      1,
      { receivedAt: page[0]!.receivedAt, id: page[0]!.id },
    );
    expect(next.map((row) => row.temperature)).toEqual([1]);
    expect(next[0]!.receivedAt).toBe("2026-01-02T03:04:05.000400Z");
    expect(
      await repository.history(
        inactiveId,
        baseTime,
        new Date(baseTime.getTime() + 2000),
        10,
      ),
    ).toEqual([]);
    expect(await repository.exists(activeId)).toBe(true);
    expect(await repository.exists(inactiveId)).toBe(false);
  });
});
