import { TypeCompiler } from "@sinclair/typebox/compiler";
import { t, type Static } from "elysia";
import { isValidNodeId } from "../modules/nodes/node-id.ts";

export const MAX_TELEMETRY_PAYLOAD_BYTES = 1024;

// oxlint-disable-next-line one-var -- The private schema stays separate from the exported byte limit constant.
const TelemetrySchema = t.Object({
    node_id: t.String(),
    temperature: t.Number(),
    humidity: t.Number({ minimum: 0, maximum: 100 }),
    gas: t.Number(),
    fan: t.Union([t.Literal(0), t.Literal(1)]),
    buzzer: t.Union([t.Literal(0), t.Literal(1)]),
    mode: t.String({ minLength: 1, pattern: "\\S" }),
    state: t.String({ minLength: 1, pattern: "\\S" }),
    sensor_ok: t.Boolean(),
    rssi: t.Number(),
    uptime: t.Number({ minimum: 0 }),
  }),
  telemetryValidator = TypeCompiler.Compile(TelemetrySchema);
export type Telemetry = Static<typeof TelemetrySchema>;

export type TelemetryValidationError =
  | "payload_too_large"
  | "invalid_topic"
  | "invalid_json"
  | "invalid_telemetry";

export type TelemetryValidationResult =
  | { ok: true; telemetry: Telemetry }
  | { ok: false; error: TelemetryValidationError };

// oxlint-disable-next-line one-var -- Validation entry point is distinct from the module's schema constants.
export const validateTelemetry = (
  topic: string,
  payload: Uint8Array,
): TelemetryValidationResult => {
  if (payload.byteLength > MAX_TELEMETRY_PAYLOAD_BYTES) {
    return { ok: false, error: "payload_too_large" };
  }

  const topicMatch = /^granary\/(?<nodeId>[^/]+)\/telemetry$/.exec(topic);
  if (!topicMatch || !isValidNodeId(topicMatch.groups?.nodeId ?? "")) {
    return { ok: false, error: "invalid_topic" };
  }

  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    return { ok: false, error: "invalid_json" };
  }

  if (!telemetryValidator.Check(value)) {
    return { ok: false, error: "invalid_telemetry" };
  }

  // oxlint-disable-next-line one-var -- Narrowed payload is created only after the schema check.
  const telemetry = value as Telemetry;
  if (telemetry.node_id !== topicMatch.groups?.nodeId) {
    return { ok: false, error: "invalid_telemetry" };
  }

  return {
    ok: true,
    telemetry: {
      node_id: telemetry.node_id,
      temperature: telemetry.temperature,
      humidity: telemetry.humidity,
      gas: telemetry.gas,
      fan: telemetry.fan,
      buzzer: telemetry.buzzer,
      mode: telemetry.mode,
      state: telemetry.state,
      sensor_ok: telemetry.sensor_ok,
      rssi: telemetry.rssi,
      uptime: telemetry.uptime,
    },
  };
};
