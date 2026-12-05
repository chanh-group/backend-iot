import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import { nodes, readings } from "../../src/infrastructure/db/schema.ts";
import { PgNodesRepository } from "../../src/modules/nodes/pg.ts";
import { requireDataTestDatabase } from "./require-isolated-config.ts";

const databaseUrl = requireDataTestDatabase();

describe("node repository PostgreSQL", () => {
  const dbClient = createDbClient(databaseUrl),
    repository = new PgNodesRepository(dbClient.db),
    activeId = `repository-active-${crypto.randomUUID()}`,
    inactiveId = `repository-inactive-${crypto.randomUUID()}`,
    baseTime = new Date("2026-01-02T03:04:05.000Z");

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
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const listedLatest = list.find((node) => node.nodeId === activeId)?.latest;
    expect(listedLatest?.temperature).toBe(2);
    expect(listedLatest?.receivedAt).toBe("2026-01-02T03:04:05.000500Z");
    expect(list.find((node) => node.nodeId === inactiveId)).toBeUndefined();

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const latest = await repository.latest(activeId);
    expect(latest?.temperature).toBe(2);
    expect(latest?.receivedAt).toBe("2026-01-02T03:04:05.000500Z");
    expect(await repository.latest(inactiveId)).toBeNull();
    expect(typeof latest?.id).toBe("bigint");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const page = await repository.history(
      activeId,
      baseTime,
      new Date(baseTime.getTime() + 2000),
      1,
    );
    expect(page.map((row) => row.temperature)).toEqual([2]);
    // oxlint-disable-next-line one-var, prefer-destructuring -- Separate declarations preserve test setup/act/assert phases. Explicit indexing clarifies the selected result position.
    const firstPageRow = page[0];
    if (!firstPageRow) {
      throw new Error("Expected first history page row");
    }
    expect(firstPageRow.receivedAt).toBe("2026-01-02T03:04:05.000500Z");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const next = await repository.history(
      activeId,
      baseTime,
      new Date(baseTime.getTime() + 2000),
      1,
      { receivedAt: firstPageRow.receivedAt, id: firstPageRow.id },
    );
    expect(next.map((row) => row.temperature)).toEqual([1]);
    // oxlint-disable-next-line one-var, prefer-destructuring -- Separate declarations preserve test setup/act/assert phases. Explicit indexing clarifies the selected result position.
    const nextPageRow = next[0];
    if (!nextPageRow) {
      throw new Error("Expected next history page row");
    }
    expect(nextPageRow.receivedAt).toBe("2026-01-02T03:04:05.000400Z");
    expect(
      await repository.history(inactiveId, baseTime, new Date(baseTime.getTime() + 2000), 10),
    ).toEqual([]);
    expect(await repository.exists(activeId)).toBe(true);
    expect(await repository.exists(inactiveId)).toBe(false);
  });
});
