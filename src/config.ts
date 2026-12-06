import { t, type Static } from "elysia";
import { Value } from "@sinclair/typebox/value";

const ConfigSchema = t.Object({
  DATABASE_URL: t.String({ minLength: 1 }),
  MQTT_URL: t.String({ minLength: 1 }),
  MQTT_USERNAME: t.String({ minLength: 1 }),
  MQTT_PASSWORD: t.String({ minLength: 1 }),
  NODE_ENV: t.Optional(
    t.Union([t.Literal("development"), t.Literal("production"), t.Literal("test")]),
  ),
  LOG_LEVEL: t.Optional(
    t.Union([
      t.Literal("fatal"),
      t.Literal("error"),
      t.Literal("warn"),
      t.Literal("info"),
      t.Literal("debug"),
      t.Literal("trace"),
      t.Literal("silent"),
    ]),
  ),
  PORT: t.Optional(t.String({ pattern: "^[0-9]+$" })),
  AUTH_ORIGIN: t.String({ minLength: 1 }),
  FCM_PROJECT_ID: t.Optional(t.String({ minLength: 1 })),
  FCM_TOKEN_ENCRYPTION_KEY: t.Optional(t.String({ minLength: 1 })),
});

type Environment = Static<typeof ConfigSchema>;

export interface AppConfig {
  databaseUrl: string;
  mqttUrl: string;
  mqttUsername: string;
  mqttPassword: string;
  environment: NonNullable<Environment["NODE_ENV"]>;
  logLevel: NonNullable<Environment["LOG_LEVEL"]>;
  port: number;
  authOrigin: string;
  push?: {
    projectId: string;
    tokenEncryptionKey: string;
  };
}

// oxlint-disable-next-line one-var -- Exported parser remains separate from the private schema and types.
export const parseConfig = (env: Record<string, string | undefined>): AppConfig => {
  const input = {
    DATABASE_URL: env.DATABASE_URL,
    MQTT_URL: env.MQTT_URL,
    MQTT_USERNAME: env.MQTT_USERNAME,
    MQTT_PASSWORD: env.MQTT_PASSWORD,
    NODE_ENV: env.NODE_ENV,
    LOG_LEVEL: env.LOG_LEVEL,
    PORT: env.PORT,
    AUTH_ORIGIN: env.AUTH_ORIGIN,
    FCM_PROJECT_ID: env.FCM_PROJECT_ID,
    FCM_TOKEN_ENCRYPTION_KEY: env.FCM_TOKEN_ENCRYPTION_KEY,
  };
  if (!Value.Check(ConfigSchema, input)) {
    const missing = [
      "DATABASE_URL",
      "MQTT_URL",
      "MQTT_USERNAME",
      "MQTT_PASSWORD",
      "AUTH_ORIGIN",
    ].filter((key) => !env[key]);
    throw new Error(
      `Invalid environment configuration${missing.length ? `; required: ${missing.join(", ")}` : ""}`,
    );
  }

  if (Boolean(input.FCM_PROJECT_ID) !== Boolean(input.FCM_TOKEN_ENCRYPTION_KEY)) {
    throw new Error(
      "Invalid environment configuration: FCM_PROJECT_ID and FCM_TOKEN_ENCRYPTION_KEY must be configured together",
    );
  }

  let mqttUrl: URL;
  try {
    mqttUrl = new URL(input.MQTT_URL);
  } catch {
    throw new Error("Invalid environment configuration: MQTT_URL must be a valid URL");
  }
  if (!["mqtt:", "mqtts:"].includes(mqttUrl.protocol) || mqttUrl.username || mqttUrl.password) {
    throw new Error(
      "Invalid environment configuration: MQTT_URL must use mqtt/mqtts without embedded credentials",
    );
  }
  if (mqttUrl.search) {
    throw new Error("Invalid environment configuration: MQTT_URL query options are not allowed");
  }
  if ((input.NODE_ENV ?? "development") === "production" && mqttUrl.protocol !== "mqtts:") {
    throw new Error("Invalid environment configuration: production requires MQTT_URL to use mqtts");
  }

  // oxlint-disable-next-line one-var -- This URL is initialized in its own guarded parse operation.
  let authOrigin: URL;
  try {
    authOrigin = new URL(input.AUTH_ORIGIN);
  } catch {
    throw new Error("Invalid environment configuration: AUTH_ORIGIN must be an origin URL");
  }
  if (
    authOrigin.origin !== input.AUTH_ORIGIN ||
    authOrigin.username ||
    authOrigin.password ||
    authOrigin.pathname !== "/" ||
    authOrigin.search ||
    authOrigin.hash
  ) {
    throw new Error(
      "Invalid environment configuration: AUTH_ORIGIN must contain only scheme, host, and port",
    );
  }
  // oxlint-disable-next-line one-var -- Environment and origin classification are separate validation inputs.
  const environment = input.NODE_ENV ?? "development",
    localOrigin =
      authOrigin.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(authOrigin.hostname);
  if (
    (environment === "production" && authOrigin.protocol !== "https:") ||
    (authOrigin.protocol !== "https:" && !(environment !== "production" && localOrigin))
  ) {
    throw new Error(
      "Invalid environment configuration: AUTH_ORIGIN must use HTTPS except for development localhost",
    );
  }

  // oxlint-disable-next-line one-var -- Port parsing follows its own range validation.
  const port = Number(input.PORT ?? "3000");
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid environment configuration: PORT must be 1-65535");
  }

  return {
    databaseUrl: input.DATABASE_URL,
    mqttUrl: mqttUrl.toString(),
    mqttUsername: input.MQTT_USERNAME,
    mqttPassword: input.MQTT_PASSWORD,
    environment,
    logLevel: input.LOG_LEVEL ?? "info",
    port,
    authOrigin: authOrigin.origin,
    ...(input.FCM_PROJECT_ID && input.FCM_TOKEN_ENCRYPTION_KEY
      ? {
          push: {
            projectId: input.FCM_PROJECT_ID,
            tokenEncryptionKey: input.FCM_TOKEN_ENCRYPTION_KEY,
          },
        }
      : {}),
  };
};

// oxlint-disable-next-line one-var -- Runtime loader is a separate public convenience entry point.
export const loadConfig = (): AppConfig => parseConfig(Bun.env);
