import { describe, expect, test } from "bun:test";
import { MAX_TELEMETRY_PAYLOAD_BYTES, validateTelemetry } from "../../../src/telemetry/validate.ts";

const sample = {
  node_id: "kho_A_01",
  temperature: 32.5,
  humidity: 78.2,
  gas: 820,
  fan: 0 as const,
  buzzer: 0 as const,
  mode: "auto",
  state: "NORMAL",
  sensor_ok: true,
  rssi: -61,
  uptime: 3600,
};

// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
const validate = (value: unknown, topic = "granary/kho_A_01/telemetry") =>
  validateTelemetry(topic, encode(value));

describe("validateTelemetry", () => {
  test("accepts valid telemetry and boundary values without assuming gas or temperature limits", () => {
    const result = validate({
      ...sample,
      temperature: -273.15,
      gas: Number.MAX_VALUE,
      humidity: 100,
      fan: 1,
      buzzer: 1,
      uptime: 0,
    });
    expect(result).toEqual({ ok: true, telemetry: expect.any(Object) });
  });

  test("requires the exact telemetry topic shape", () => {
    for (const topic of [
      "granary//telemetry",
      "granary/a/b/telemetry",
      "granary/a+/telemetry",
      "granary/a#/telemetry",
      `granary/a\u0000id/telemetry`,
      "granary/a/status",
      "x/a/telemetry",
    ]) {
      expect(validateTelemetry(topic, encode(sample))).toEqual({
        ok: false,
        error: "invalid_topic",
      });
    }
  });

  test("rejects invalid JSON and non-object JSON without exposing payload", () => {
    expect(validateTelemetry("granary/kho_A_01/telemetry", new TextEncoder().encode("{"))).toEqual({
      ok: false,
      error: "invalid_json",
    });
    expect(validateTelemetry("granary/kho_A_01/telemetry", encode(null))).toEqual({
      ok: false,
      error: "invalid_telemetry",
    });
  });

  test("enforces payload byte limit at the boundary", () => {
    const atLimit = new Uint8Array(MAX_TELEMETRY_PAYLOAD_BYTES);
    expect(validateTelemetry("granary/kho_A_01/telemetry", atLimit)).toEqual({
      ok: false,
      error: "invalid_json",
    });
    expect(
      validateTelemetry(
        "granary/kho_A_01/telemetry",
        new Uint8Array(MAX_TELEMETRY_PAYLOAD_BYTES + 1),
      ),
    ).toEqual({ ok: false, error: "payload_too_large" });
  });

  test("rejects malformed UTF-8 strictly", () => {
    expect(validateTelemetry("granary/kho_A_01/telemetry", new Uint8Array([0xc3, 0x28]))).toEqual({
      ok: false,
      error: "invalid_json",
    });
  });

  test("returns only validated telemetry fields", () => {
    expect(validate({ ...sample, unrecognized: "discard me" })).toEqual({
      ok: true,
      telemetry: sample,
    });
  });

  test("accepts otherwise unrestricted topic segment characters", () => {
    const nodeId = "zone A.é:02";
    expect(
      validateTelemetry(`granary/${nodeId}/telemetry`, encode({ ...sample, node_id: nodeId })),
    ).toMatchObject({ ok: true });
  });

  test("requires payload node ID to match topic", () => {
    expect(validate({ ...sample, node_id: "another" })).toEqual({
      ok: false,
      error: "invalid_telemetry",
    });
  });

  test("rejects missing or invalid fields, non-finite numbers, and out-of-range values", () => {
    const invalidValues: unknown[] = [
      { ...sample, temperature: null },
      { ...sample, humidity: -0.1 },
      { ...sample, humidity: 100.1 },
      { ...sample, gas: "820" },
      { ...sample, fan: 2 },
      { ...sample, buzzer: -1 },
      { ...sample, mode: "  " },
      { ...sample, state: "\t\n" },
      { ...sample, state: "" },
      { ...sample, sensor_ok: 1 },
      { ...sample, rssi: "-61" },
      { ...sample, uptime: -1 },

      Object.fromEntries(Object.entries(sample).filter(([key]) => key !== "gas")),
    ];
    expect(
      validateTelemetry(
        "granary/kho_A_01/telemetry",
        new TextEncoder().encode(JSON.stringify(sample).replace("3600", "1e400")),
      ),
    ).toEqual({ ok: false, error: "invalid_telemetry" });
    for (const value of invalidValues) {
      expect(validate(value)).toEqual({
        ok: false,
        error: "invalid_telemetry",
      });
    }
  });
});
