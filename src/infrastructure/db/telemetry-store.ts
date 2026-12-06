import { and, eq, inArray } from "drizzle-orm";
import type { Telemetry } from "../../telemetry/validate.ts";
import type { Alert } from "../../modules/alerts/repository.ts";
import { evaluateHumidityAlert } from "../../modules/alerts/humidity-rule.ts";
import type { createDbClient } from "./client.ts";
import { alertEvents, alerts, nodes, pushTasks, readings } from "./schema.ts";
import { lastSeenAtSql } from "./timestamps.ts";
import {
  emitPostCommit,
  type PostCommitEmitter,
  type PostCommitEvent,
} from "../../modules/post-commit.ts";

type Database = ReturnType<typeof createDbClient>["db"];

export const createTelemetryStore = (db: Database, postCommit?: PostCommitEmitter) => ({
  async saveIfActive(telemetry: Telemetry, receivedAt: Date): Promise<boolean> {
    const result = await db.transaction(async (tx) => {
      const [node] = await tx
        .select({ nodeId: nodes.nodeId })
        .from(nodes)
        .where(and(eq(nodes.nodeId, telemetry.node_id), eq(nodes.isActive, true)))
        .for("update");

      if (!node) {
        return { saved: false, events: [] as PostCommitEvent[] };
      }

      // oxlint-disable-next-line one-var -- Collect post-commit events separately from the alert-rule lookup.
      const events: PostCommitEvent[] = [{ type: "telemetry.received", telemetry, receivedAt }];

      // oxlint-disable-next-line one-var -- The alert lookup must complete before the derived rule action is evaluated.
      const [activeAlert] = await tx
          .select({ id: alerts.id, status: alerts.status, type: alerts.type, value: alerts.value })
          .from(alerts)
          .where(
            and(
              eq(alerts.nodeId, telemetry.node_id),
              eq(alerts.type, "humidity_high"),
              inArray(alerts.status, ["open", "ack"]),
            ),
          )
          .limit(1),
        action = evaluateHumidityAlert({
          humidity: telemetry.humidity,
          sensorOk: telemetry.sensor_ok,
          activeStatus:
            activeAlert?.status === "open" || activeAlert?.status === "ack"
              ? activeAlert.status
              : null,
        });

      await tx.insert(readings).values({
        nodeId: telemetry.node_id,
        temperature: telemetry.temperature,
        humidity: telemetry.humidity,
        gas: telemetry.gas,
        fan: telemetry.fan,
        buzzer: telemetry.buzzer,
        mode: telemetry.mode,
        state: telemetry.state,
        sensorOk: telemetry.sensor_ok,
        rssi: telemetry.rssi,
        uptime: telemetry.uptime,
        receivedAt,
      });

      if (action === "open") {
        const [openedAlert] = await tx
          .insert(alerts)
          .values({
            nodeId: telemetry.node_id,
            type: "humidity_high",
            value: telemetry.humidity,
            status: "open",
          })
          .returning({ id: alerts.id });

        if (!openedAlert) {
          throw new Error("Alert insert did not return its ID");
        }
        await tx.insert(alertEvents).values({
          alertId: openedAlert.id,
          nodeId: telemetry.node_id,
          transition: "opened",
          createdAt: receivedAt,
        });
        await tx.insert(pushTasks).values({ alertId: openedAlert.id, transition: "opened" });
        events.push({
          type: "alert.opened",
          occurredAt: receivedAt,
          alert: {
            id: openedAlert.id,
            nodeId: telemetry.node_id,
            type: "humidity_high",
            value: telemetry.humidity,
            status: "open" as const,
          } satisfies Pick<Alert, "id" | "nodeId" | "type" | "value" | "status">,
        });
      } else if (action === "resolve" && activeAlert) {
        await tx
          .update(alerts)
          .set({ status: "resolved", resolvedAt: receivedAt })
          .where(eq(alerts.id, activeAlert.id));
        await tx.insert(alertEvents).values({
          alertId: activeAlert.id,
          nodeId: telemetry.node_id,
          transition: "resolved",
          createdAt: receivedAt,
        });
        await tx.insert(pushTasks).values({ alertId: activeAlert.id, transition: "resolved" });
        events.push({
          type: "alert.resolved",
          occurredAt: receivedAt,
          alert: {
            id: activeAlert.id,
            nodeId: telemetry.node_id,
            type: activeAlert.type,
            value: activeAlert.value,
            status: "resolved" as const,
          } satisfies Pick<Alert, "id" | "nodeId" | "type" | "value" | "status">,
        });
      }

      await tx
        .update(nodes)
        .set({
          lastSeenAt: lastSeenAtSql(receivedAt),
        })
        .where(eq(nodes.nodeId, telemetry.node_id));

      return { saved: true, events };
    });
    if (result.saved) {
      for (const event of result.events) {
        emitPostCommit(postCommit, event);
      }
    }
    return result.saved;
  },
});
