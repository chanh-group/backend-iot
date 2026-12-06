import { and, desc, eq, exists, getTableColumns, gte, inArray, lt, sql } from "drizzle-orm";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import {
  alertEvents,
  alerts,
  appUsers,
  nodePermissions,
  pushTasks,
} from "../../infrastructure/db/schema.ts";
import type { Alert, AlertActor, AlertListItem, AlertsRepository } from "./repository.ts";

export class PgAlertsRepository implements AlertsRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async list(input: Parameters<AlertsRepository["list"]>[0]): Promise<AlertListItem[]> {
    const { nodeId, status, from, to, limit, cursor, userId } = input,
      list = (db: Pick<typeof this.db, "select">) =>
        db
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
              userId === undefined
                ? undefined
                : exists(
                    db
                      .select({ nodeId: nodePermissions.nodeId })
                      .from(nodePermissions)
                      .where(
                        and(
                          eq(nodePermissions.userId, userId),
                          eq(nodePermissions.nodeId, alerts.nodeId),
                          inArray(nodePermissions.permission, ["read", "write"]),
                        ),
                      ),
                  ),
            ),
          )
          .orderBy(desc(alerts.createdAt), desc(alerts.id))
          .limit(limit);

    if (userId === undefined) {
      return list(this.db);
    }

    return this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: appUsers.id })
        .from(appUsers)
        .where(and(eq(appUsers.id, userId), eq(appUsers.isActive, true)))
        .for("share");
      if (!user) {
        return [];
      }
      await tx
        .select({ nodeId: nodePermissions.nodeId })
        .from(nodePermissions)
        .where(eq(nodePermissions.userId, userId))
        .for("share");
      return list(tx);
    });
  }

  async acknowledge(
    id: string,
    actor: AlertActor,
  ): Promise<{ alert: Alert; changed: boolean } | null> {
    return this.db.transaction(async (tx) => {
      if (actor.role === "user") {
        const [user] = await tx
          .select({ id: appUsers.id })
          .from(appUsers)
          .where(and(eq(appUsers.id, actor.id), eq(appUsers.isActive, true)))
          .for("share");
        if (!user) {
          return null;
        }
        // oxlint-disable-next-line one-var -- Lock the grant only after confirming the active user.
        const [grant] = await tx
          .select({ nodeId: nodePermissions.nodeId })
          .from(nodePermissions)
          .where(
            and(
              eq(nodePermissions.userId, actor.id),
              eq(nodePermissions.permission, "write"),
              exists(
                tx
                  .select({ nodeId: alerts.nodeId })
                  .from(alerts)
                  .where(and(eq(alerts.id, id), eq(alerts.nodeId, nodePermissions.nodeId))),
              ),
            ),
          )
          .for("share");
        if (!grant) {
          return null;
        }
      }

      const [updated] = await tx
        .update(alerts)
        .set({
          status: "ack",
          acknowledgedAt: new Date(),
          acknowledgedBy: actor.role === "admin" ? actor.id : null,
          acknowledgedByUserId: actor.role === "user" ? actor.id : null,
        })
        .where(
          and(
            eq(alerts.id, id),
            eq(alerts.status, "open"),
            actor.role === "user"
              ? exists(
                  tx
                    .select({ nodeId: nodePermissions.nodeId })
                    .from(nodePermissions)
                    .where(
                      and(
                        eq(nodePermissions.userId, actor.id),
                        eq(nodePermissions.nodeId, alerts.nodeId),
                        eq(nodePermissions.permission, "write"),
                      ),
                    ),
                )
              : undefined,
          ),
        )
        .returning();
      if (updated) {
        await tx.insert(alertEvents).values({
          alertId: updated.id,
          nodeId: updated.nodeId,
          transition: "acknowledged",
        });
        await tx.insert(pushTasks).values({ alertId: updated.id, transition: "acknowledged" });
        return { alert: updated, changed: true };
      }

      // oxlint-disable-next-line one-var -- Keep the fallback read after the conditional update.
      const [existing] = await tx.select().from(alerts).where(eq(alerts.id, id)).limit(1);
      return existing ? { alert: existing, changed: false } : null;
    });
  }
}
