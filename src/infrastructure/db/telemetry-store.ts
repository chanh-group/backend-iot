import { and, eq } from "drizzle-orm";
import type { Telemetry } from "../../telemetry/validate.ts";
import type { createDbClient } from "./client.ts";
import { nodes, readings } from "./schema.ts";
import { lastSeenAtSql } from "./timestamps.ts";

type Database = ReturnType<typeof createDbClient>["db"];

export function createTelemetryStore(db: Database) {
  return {
    async saveIfActive(
      telemetry: Telemetry,
      receivedAt: Date,
    ): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [node] = await tx
          .select({ nodeId: nodes.nodeId })
          .from(nodes)
          .where(
            and(eq(nodes.nodeId, telemetry.node_id), eq(nodes.isActive, true)),
          )
          .for("update");

        if (!node) return false;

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

        await tx
          .update(nodes)
          .set({
            lastSeenAt: lastSeenAtSql(receivedAt),
          })
          .where(eq(nodes.nodeId, telemetry.node_id));

        return true;
      });
    },
  };
}
