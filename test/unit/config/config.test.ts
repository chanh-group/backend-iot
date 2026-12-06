import { describe, expect, test } from "bun:test";
import { loadConfig, parseConfig } from "../../../src/config.ts";

const requiredEnv = {
  DATABASE_URL: "postgres://db",
  MQTT_URL: "mqtt://broker",
  MQTT_USERNAME: "backend",
  MQTT_PASSWORD: "mqtt-secret",
  AUTH_ORIGIN: "http://localhost:3000",
};

describe("parseConfig", () => {
  test("loads required values and defaults", () => {
    expect(parseConfig(requiredEnv)).toEqual({
      databaseUrl: "postgres://db",
      mqttUrl: "mqtt://broker",
      mqttUsername: "backend",
      mqttPassword: "mqtt-secret",
      environment: "development",
      logLevel: "info",
      port: 3000,
      authOrigin: "http://localhost:3000",
    });
  });

  test("enables push only when project ID and token encryption key are both configured", () => {
    expect(parseConfig(requiredEnv).push).toBeUndefined();
    expect(
      parseConfig({
        ...requiredEnv,
        FCM_PROJECT_ID: "iot-project",
        FCM_TOKEN_ENCRYPTION_KEY: "configured-out-of-band",
      }).push,
    ).toEqual({
      projectId: "iot-project",
      tokenEncryptionKey: "configured-out-of-band",
    });
    expect(() => parseConfig({ ...requiredEnv, FCM_PROJECT_ID: "iot-project" })).toThrow(
      "must be configured together",
    );
    expect(() =>
      parseConfig({ ...requiredEnv, FCM_TOKEN_ENCRYPTION_KEY: "configured-out-of-band" }),
    ).toThrow("must be configured together");
  });

  test("requires MQTT credentials without echoing secret values", () => {
    expect(() => parseConfig({ ...requiredEnv, MQTT_USERNAME: undefined })).toThrow(
      "MQTT_USERNAME",
    );
    expect(() => parseConfig({ ...requiredEnv, MQTT_PASSWORD: undefined })).toThrow(
      "MQTT_PASSWORD",
    );
    let errorMessage = "";
    try {
      parseConfig({
        ...requiredEnv,
        MQTT_USERNAME: undefined,
        MQTT_PASSWORD: "do-not-print",
      });
    } catch (error) {
      errorMessage = (error as Error).message;
    }
    expect(errorMessage).not.toContain("do-not-print");
  });

  test("loads values from the process environment", () => {
    const envKeys = [
      "DATABASE_URL",
      "MQTT_URL",
      "MQTT_USERNAME",
      "MQTT_PASSWORD",
      "AUTH_ORIGIN",
    ] as const;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const previous = Object.fromEntries(envKeys.map((key) => [key, Bun.env[key]]));
    Object.assign(Bun.env, {
      DATABASE_URL: "postgres://from-env",
      MQTT_URL: "mqtt://from-env",
      MQTT_USERNAME: "from-env-user",
      MQTT_PASSWORD: "from-env-password",
      AUTH_ORIGIN: "http://localhost:3000",
    });
    try {
      expect(loadConfig().databaseUrl).toBe("postgres://from-env");
    } finally {
      for (const key of envKeys) {
        const value = previous[key];
        if (value === undefined) {
          delete Bun.env[key];
        } else {
          Bun.env[key] = value;
        }
      }
    }
  });

  test("requires secure MQTT in production and rejects URL options or credentials", () => {
    expect(
      parseConfig({
        ...requiredEnv,
        MQTT_URL: "mqtts://broker",
        NODE_ENV: "production",
        AUTH_ORIGIN: "https://iot.example",
      }).mqttUrl,
    ).toBe("mqtts://broker");
    expect(() => parseConfig({ ...requiredEnv, NODE_ENV: "production" })).toThrow(
      "requires MQTT_URL to use mqtts",
    );
    expect(() => parseConfig({ ...requiredEnv, MQTT_URL: "mqtt://user:secret@broker" })).toThrow(
      "without embedded credentials",
    );
    expect(() =>
      parseConfig({
        ...requiredEnv,
        MQTT_URL: "mqtts://broker?rejectUnauthorized=false",
      }),
    ).toThrow("query options are not allowed");

    expect(() => parseConfig({ ...requiredEnv, NODE_ENV: "prod" })).toThrow();
    expect(() => parseConfig({ ...requiredEnv, AUTH_ORIGIN: undefined })).toThrow("AUTH_ORIGIN");
    expect(() => parseConfig({ ...requiredEnv, AUTH_ORIGIN: "https://iot.example/path" })).toThrow(
      "AUTH_ORIGIN",
    );
    expect(() =>
      parseConfig({
        ...requiredEnv,
        NODE_ENV: "production",
        MQTT_URL: "mqtts://broker",
        AUTH_ORIGIN: "http://iot.example",
      }),
    ).toThrow("HTTPS");
    expect(() => parseConfig({ ...requiredEnv, PORT: "70000" })).toThrow("PORT");
  });
});
