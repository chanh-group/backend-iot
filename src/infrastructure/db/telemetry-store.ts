import { and, eq, inArray } from "drizzle-orm";
import type { Telemetry } from "../../telemetry/validate.ts";
import { evaluateHumidityAlert } from "../../modules/alerts/humidity-rule.ts";
import type { createDbClient } from "./client.ts";
import { alertEvents, alerts, nodes, readings } from "./schema.ts";
import { lastSeenAtSql } from "./timestamps.ts";

type Database = ReturnType<typeof createDbClient>["db"];

export const createTelemetryStore = (db: Database) => ({
  async saveIfActive(telemetry: Telemetry, receivedAt: Date): Promise<boolean> {
    return db.transaction(async (tx) => {
      const [node] = await tx
        .select({ nodeId: nodes.nodeId })
        .from(nodes)
        .where(and(eq(nodes.nodeId, telemetry.node_id), eq(nodes.isActive, true)))
        .for("update");

      if (!node) {
        return false;
      }

      // oxlint-disable-next-line one-var -- The alert lookup must complete before the derived rule action is evaluated.
      const [activeAlert] = await tx
          .select({ id: alerts.id, status: alerts.status })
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
      }

      await tx
        .update(nodes)
        .set({
          lastSeenAt: lastSeenAtSql(receivedAt),
        })
        .where(eq(nodes.nodeId, telemetry.node_id));

      return true;
    });
  },
});
