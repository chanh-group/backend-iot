export const MAX_TELEMETRY_PAYLOAD_BYTES = 1024;

export interface Telemetry {
  node_id: string;
  temperature: number;
  humidity: number;
  gas: number;
  fan: 0 | 1;
  buzzer: 0 | 1;
  mode: string;
  state: string;
  sensor_ok: boolean;
  rssi: number;
  uptime: number;
}

export type TelemetryValidationError =
  "payload_too_large" | "invalid_topic" | "invalid_json" | "invalid_telemetry";

export type TelemetryValidationResult =
  | { ok: true; telemetry: Telemetry }
  | { ok: false; error: TelemetryValidationError };

export function validateTelemetry(
  topic: string,
  payload: Uint8Array,
): TelemetryValidationResult {
  if (payload.byteLength > MAX_TELEMETRY_PAYLOAD_BYTES) {
    return { ok: false, error: "payload_too_large" };
  }

  const topicMatch = /^granary\/([^/]+)\/telemetry$/.exec(topic);
  if (!topicMatch) return { ok: false, error: "invalid_topic" };

  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(payload),
    );
  } catch {
    return { ok: false, error: "invalid_json" };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "invalid_telemetry" };
  }

  const telemetry = value as Record<string, unknown>;
  const finiteNumber = (field: string) =>
    typeof telemetry[field] === "number" && Number.isFinite(telemetry[field]);
  const nonEmptyString = (field: string) =>
    typeof telemetry[field] === "string" && telemetry[field].trim().length > 0;

  if (
    telemetry.node_id !== topicMatch[1] ||
    !finiteNumber("temperature") ||
    !finiteNumber("humidity") ||
    (telemetry.humidity as number) < 0 ||
    (telemetry.humidity as number) > 100 ||
    !finiteNumber("gas") ||
    (telemetry.fan !== 0 && telemetry.fan !== 1) ||
    (telemetry.buzzer !== 0 && telemetry.buzzer !== 1) ||
    !nonEmptyString("mode") ||
    !nonEmptyString("state") ||
    typeof telemetry.sensor_ok !== "boolean" ||
    !finiteNumber("rssi") ||
    !finiteNumber("uptime") ||
    (telemetry.uptime as number) < 0
  ) {
    return { ok: false, error: "invalid_telemetry" };
  }

  return {
    ok: true,
    telemetry: {
      node_id: telemetry.node_id as string,
      temperature: telemetry.temperature as number,
      humidity: telemetry.humidity as number,
      gas: telemetry.gas as number,
      fan: telemetry.fan as 0 | 1,
      buzzer: telemetry.buzzer as 0 | 1,
      mode: telemetry.mode as string,
      state: telemetry.state as string,
      sensor_ok: telemetry.sensor_ok as boolean,
      rssi: telemetry.rssi as number,
      uptime: telemetry.uptime as number,
    },
  };
}
