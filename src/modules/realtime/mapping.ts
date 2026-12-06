import type { PostCommitEvent } from "../post-commit.ts";
import type { RealtimeEvent } from "./handle.ts";

export const toRealtimeEvent = (event: PostCommitEvent): RealtimeEvent => {
  if (event.type === "telemetry.received") {
    return {
      type: "reading",
      data: {
        node_id: event.telemetry.node_id,
        temperature: event.telemetry.temperature,
        humidity: event.telemetry.humidity,
        gas: event.telemetry.gas,
        created_at: event.receivedAt.toISOString(),
      },
    };
  }
  return {
    type: "alert",
    data: {
      id: event.alert.id,
      node_id: event.alert.nodeId,
      type: event.alert.type,
      status: event.alert.status,
      created_at: event.occurredAt.toISOString(),
    },
  };
};
