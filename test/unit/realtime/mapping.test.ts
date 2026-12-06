import { describe, expect, it } from "bun:test";
import { toRealtimeEvent } from "../../../src/modules/realtime/mapping.ts";
import type { Telemetry } from "../../../src/telemetry/validate.ts";

const telemetry = {
  node_id: "node-1",
  temperature: 25,
  humidity: 40,
  gas: 500,
  fan: 0,
  buzzer: 0,
  mode: "auto",
  state: "normal",
  sensor_ok: true,
  rssi: -50,
  uptime: 10,
} as const satisfies Telemetry;

describe("realtime event mapping", () => {
  it("uses server receipt time for readings", () => {
    expect(
      toRealtimeEvent({
        type: "telemetry.received",
        telemetry,
        receivedAt: new Date("2026-12-06T12:00:00.000Z"),
      }),
    ).toEqual({
      type: "reading",
      data: {
        node_id: "node-1",
        temperature: 25,
        humidity: 40,
        gas: 500,
        created_at: "2026-12-06T12:00:00.000Z",
      },
    });
  });

  it("uses the committed alert transition timestamp", () => {
    expect(
      toRealtimeEvent({
        type: "alert.opened",
        occurredAt: new Date("2026-12-06T12:01:00.000Z"),
        alert: {
          id: "alert-1",
          nodeId: "node-1",
          type: "humidity_high",
          value: 90,
          status: "open",
        },
      }),
    ).toMatchObject({
      type: "alert",
      data: {
        id: "alert-1",
        node_id: "node-1",
        status: "open",
        created_at: "2026-12-06T12:01:00.000Z",
      },
    });
  });
});
