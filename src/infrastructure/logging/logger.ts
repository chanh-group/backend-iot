import pino from "pino";
import type { DestinationStream } from "pino";
import type { AppConfig } from "../../config.ts";

export function createLogger(
  config: Pick<AppConfig, "environment" | "logLevel">,
  destination?: DestinationStream,
) {
  return pino(
    {
      level: config.logLevel,
      base: { service: "backend-iot", environment: config.environment },
      redact: {
        paths: [
          "password",
          "*.password",
          "password_hash",
          "*.password_hash",
          "token",
          "*.token",
          "authorization",
          "*.authorization",
          "cookie",
          "*.cookie",
          "DATABASE_URL",
          "MQTT_URL",
        ],
        censor: "[REDACTED]",
      },
    },
    destination,
  );
}
