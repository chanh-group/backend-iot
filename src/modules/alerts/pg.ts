import { and, desc, eq, getTableColumns, gte, lt, sql } from "drizzle-orm";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import { alerts } from "../../infrastructure/db/schema.ts";
import type { Alert, AlertListItem, AlertsRepository } from "./repository.ts";

export class PgAlertsRepository implements AlertsRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async list(input: Parameters<AlertsRepository["list"]>[0]): Promise<AlertListItem[]> {
    const { nodeId, status, from, to, limit, cursor } = input;

    return this.db
      .select({
        ...getTableColumns(alerts),
        cursorCreatedAt: sql<string>`to_char(${alerts.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(alerts)
      .where(
        and(
          nodeId === undefined ? undefined : eq(alerts.nodeId, nodeId),
          status === undefined ? undefined : eq(alerts.status, status),
          from === undefined ? undefined : gte(alerts.createdAt, from),
          to === undefined ? undefined : lt(alerts.createdAt, to),
          cursor
            ? sql`(${alerts.createdAt}, ${alerts.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(alerts.createdAt), desc(alerts.id))
      .limit(limit);
  }

  async acknowledge(id: string, adminId: string): Promise<Alert | null> {
    const [updated] = await this.db
      .update(alerts)
      .set({ status: "ack", acknowledgedAt: new Date(), acknowledgedBy: adminId })
      .where(and(eq(alerts.id, id), eq(alerts.status, "open")))
      .returning();
    if (updated) {
      return updated;
    }

    // oxlint-disable-next-line one-var -- Keep the fallback read after the conditional update.
    const [existing] = await this.db.select().from(alerts).where(eq(alerts.id, id)).limit(1);
    return existing ?? null;
  }
}
