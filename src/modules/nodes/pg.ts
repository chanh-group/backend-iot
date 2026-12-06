import { and, desc, eq, getTableColumns, gte, lt, sql } from "drizzle-orm";
import { PostgresError } from "postgres";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import { nodes, readings } from "../../infrastructure/db/schema.ts";
import type { NodeRecord, NodeSummary, NodesRepository, Reading } from "./repository.ts";

export type { NodeSummary, Reading } from "./repository.ts";

export class PgNodesRepository implements NodesRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async create(
    input: Pick<NodeRecord, "nodeId" | "name" | "location">,
  ): Promise<NodeRecord | null> {
    try {
      const [node] = await this.db.insert(nodes).values(input).returning();
      return node ?? null;
    } catch (error) {
      if (
        error instanceof PostgresError &&
        error.code === "23505" &&
        error.constraint_name === "nodes_pkey"
      ) {
        return null;
      }
      throw error;
    }
  }

  async update(
    nodeId: string,
    input: Partial<Pick<NodeRecord, "name" | "location" | "isActive">>,
  ): Promise<NodeRecord | null> {
    const [node] = await this.db
      .update(nodes)
      .set(input)
      .where(eq(nodes.nodeId, nodeId))
      .returning();
    return node ?? null;
  }

  async list(): Promise<NodeSummary[]> {
    const latestReading = sql`LATERAL (
      SELECT * FROM readings r
      WHERE r.node_id = ${nodes.nodeId}
      ORDER BY r.received_at DESC, r.id DESC
      LIMIT 1
    ) AS latest_reading`,
      rows = await this.db
        .select({
          nodeId: nodes.nodeId,
          name: nodes.name,
          location: nodes.location,
          isActive: nodes.isActive,
          lastSeenAt: nodes.lastSeenAt,
          reading: {
            id: sql<bigint | null>`latest_reading.id`.mapWith(BigInt),
            nodeId: sql<string | null>`latest_reading.node_id`,
            temperature: sql<number | null>`latest_reading.temperature`,
            humidity: sql<number | null>`latest_reading.humidity`,
            gas: sql<number | null>`latest_reading.gas`,
            fan: sql<number | null>`latest_reading.fan`,
            buzzer: sql<number | null>`latest_reading.buzzer`,
            mode: sql<string | null>`latest_reading.mode`,
            state: sql<string | null>`latest_reading.state`,
            sensorOk: sql<boolean | null>`latest_reading.sensor_ok`,
            rssi: sql<number | null>`latest_reading.rssi`,
            uptime: sql<number | null>`latest_reading.uptime`,
            receivedAt: sql<
              string | null
            >`to_char(latest_reading.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          },
        })
        .from(nodes)
        .leftJoin(latestReading, sql`true`)
        .where(eq(nodes.isActive, true));

    return rows.map(({ reading, ...node }) => ({
      ...node,
      latest: reading.id == null ? null : (reading as Reading),
    }));
  }

  async latest(nodeId: string): Promise<Reading | null> {
    const [row] = await this.db
      .select({
        reading: {
          ...getTableColumns(readings),
          receivedAt: sql<string>`to_char(${readings.receivedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        },
      })
      .from(readings)
      .innerJoin(nodes, and(eq(nodes.nodeId, readings.nodeId), eq(nodes.isActive, true)))
      .where(eq(readings.nodeId, nodeId))
      .orderBy(desc(readings.receivedAt), desc(readings.id))
      .limit(1);
    return row?.reading ?? null;
  }

  // oxlint-disable-next-line max-params -- Mirrors the repository's explicit history query contract.
  async history(
    nodeId: string,
    from: Date,
    to: Date,
    limit: number,
    cursor?: { receivedAt: string; id: bigint },
  ): Promise<Reading[]> {
    const cursorFilter = cursor
      ? sql`(${readings.receivedAt}, ${readings.id}) < (${cursor.receivedAt}::timestamptz, ${cursor.id}::bigint)`
      : undefined;
    return this.db
      .select({
        ...getTableColumns(readings),
        receivedAt: sql<string>`to_char(${readings.receivedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(readings)
      .innerJoin(nodes, and(eq(nodes.nodeId, readings.nodeId), eq(nodes.isActive, true)))
      .where(
        and(
          eq(readings.nodeId, nodeId),
          gte(readings.receivedAt, from),
          lt(readings.receivedAt, to),
          cursorFilter,
        ),
      )
      .orderBy(desc(readings.receivedAt), desc(readings.id))
      .limit(limit);
  }

  async exists(nodeId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ nodeId: nodes.nodeId })
      .from(nodes)
      .where(and(eq(nodes.nodeId, nodeId), eq(nodes.isActive, true)))
      .limit(1);
    return row !== undefined;
  }
}
