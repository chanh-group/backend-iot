import { describe, expect, test } from "bun:test";
import { createIngestReading } from "../../../src/modules/readings/ingest-reading.ts";
import type { Telemetry } from "../../../src/telemetry/validate.ts";

const telemetry = {
  node_id: "kho_A_01",
  temperature: 32.5,
  humidity: 78.2,
  gas: 820,
  fan: 0,
  buzzer: 0,
  mode: "auto",
  state: "NORMAL",
  sensor_ok: true,
  rssi: -61,
  uptime: 3600,
} satisfies Telemetry;
// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
const topic = "granary/kho_A_01/telemetry";
// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
const payload = new TextEncoder().encode(JSON.stringify(telemetry));

describe("createIngestReading", () => {
  test("saves validated telemetry using the receive time captured before storage", async () => {
    const receivedAt = new Date("2026-01-02T03:04:05.000Z");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const ingest = createIngestReading({
      saveIfActive: async (value, date) => {
        expect(value).toEqual(telemetry);
        expect(date).toBe(receivedAt);
        return true;
      },
    });
    expect(await ingest(topic, payload, receivedAt)).toEqual({
      status: "saved",
      receivedAt,
    });
  });

  test("ignores unknown or inactive nodes", async () => {
    const ingest = createIngestReading({ saveIfActive: async () => false });
    expect(await ingest(topic, payload, new Date())).toEqual({
      status: "ignored",
      reason: "unknown_or_inactive_node",
    });
  });

  test("rejects invalid input without touching storage", async () => {
    let called = false;
    const ingest = createIngestReading({
      saveIfActive: async () => {
        called = true;
        return true;
      },
    });
    expect(await ingest(topic, new TextEncoder().encode("not json"), new Date())).toEqual({
      status: "rejected",
      reason: "invalid_json",
    });
    expect(called).toBe(false);
  });

  test("propagates storage errors", async () => {
    const failure = new Error("database unavailable");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const ingest = createIngestReading({
      saveIfActive: async () => {
        throw failure;
      },
    });
    await expect(ingest(topic, payload, new Date())).rejects.toBe(failure);
  });
});
