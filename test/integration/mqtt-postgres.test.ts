import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";

import { connect, type MqttClient } from "mqtt";

import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  adminUsers,
  alertEvents,
  alerts,
  nodes,
  readings,
} from "../../src/infrastructure/db/schema.ts";
import { createTelemetryStore } from "../../src/infrastructure/db/telemetry-store.ts";
import { startTelemetryIngestion } from "../../src/infrastructure/mqtt/telemetry-client.ts";
import { createLogger } from "../../src/infrastructure/logging/logger.ts";
import { createApp } from "../../src/app.ts";
import { createAuthServiceForDatabase } from "../../src/modules/auth/service.ts";

import { PgNodesRepository } from "../../src/modules/nodes/pg.ts";
import { NodesService, NodesConstants } from "../../src/modules/nodes/service.ts";
import { createIngestReading } from "../../src/modules/readings/ingest-reading.ts";
import { requireDataAndMqttTestConfig } from "./require-isolated-config.ts";

const { databaseUrl, mqttUrl, backendUsername, backendPassword, nodeId, nodePassword } =
    requireDataAndMqttTestConfig(),
  dbClient = createDbClient(databaseUrl),
  store = createTelemetryStore(dbClient.db),
  ingestionClient = connect(mqttUrl, {
    username: backendUsername,
    password: backendPassword,
    connectTimeout: 10_000,
  }),
  subscriptionReady = waitForSubscription(ingestionClient),
  ingestion = startTelemetryIngestion(
    ingestionClient,
    createIngestReading(store),
    createLogger({ environment: "test", logLevel: "fatal" }),
  ),
  auth = createAuthServiceForDatabase(dbClient.db),
  nodesService = new NodesService(new PgNodesRepository(dbClient.db), ingestion.isConnected),
  app = createApp(
    auth,
    nodesService,
    "http://localhost",
    false,
    createLogger({ environment: "test", logLevel: "fatal" }),
  ),
  adminUsername = `integration-admin-${crypto.randomUUID()}`,
  adminPassword = "integration-only-password-long-enough",
  freshnessNode = `integration-freshness-${crypto.randomUUID()}`,
  session = { token: "" },
  publisher = connect(mqttUrl, {
    username: nodeId,
    password: nodePassword,
    connectTimeout: 10_000,
  }),
  inactiveNode = `integration-inactive-${crypto.randomUUID()}`,
  unknownNode = `integration-unknown-${crypto.randomUUID()}`,
  humidityNode = `integration-alert-${crypto.randomUUID()}`,
  concurrentHumidityNode = `integration-alert-${crypto.randomUUID()}`,
  invalidHumidityNode = `integration-alert-${crypto.randomUUID()}`,
  rollbackHumidityNode = `integration-alert-${crypto.randomUUID()}`,
  payload = (nodeId: string, humidity = 48, sensorOk = true) =>
    JSON.stringify({
      node_id: nodeId,
      temperature: 23.5,
      humidity,
      gas: 12,
      fan: 0,
      buzzer: 0,
      mode: "auto",
      state: "NORMAL",
      sensor_ok: sensorOk,
      rssi: -60,
      uptime: 120,
    }),
  ingestHumidity = (targetNode: string, humidity: number, sensorOk = true) =>
    createIngestReading(store)(
      `granary/${targetNode}/telemetry`,
      Buffer.from(payload(targetNode, humidity, sensorOk)),
      new Date(),
    );

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function timeout<T>(promise: Promise<T>, message: string, ms = 10_000) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function waitForConnect(client: MqttClient) {
  return timeout(
    new Promise<void>((resolve, reject) => {
      if (client.connected) {
        return resolve();
      }
      client.once("connect", () => resolve());
      client.once("error", () => reject(new Error("MQTT client connection failed")));
    }),
    "Timed out waiting for MQTT connection",
  );
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function waitForSubscription(client: MqttClient) {
  return timeout(
    new Promise<void>((resolve, reject) => {
      let subscribeSent = false;
      const onPacketSend = (packet: { cmd: string }) => {
          if (packet.cmd === "subscribe") {
            subscribeSent = true;
          }
        },
        onPacketReceive = (packet: { cmd: string }) => {
          if (subscribeSent && packet.cmd === "suback") {
            cleanup();
            resolve();
          }
        },
        onError = () => {
          cleanup();
          reject(new Error("Backend MQTT subscription failed"));
        },
        cleanup = () => {
          client.removeListener("packetsend", onPacketSend);
          client.removeListener("packetreceive", onPacketReceive);
          client.removeListener("error", onError);
        };
      client.on("packetsend", onPacketSend);
      client.on("packetreceive", onPacketReceive);
      client.once("error", onError);
    }),
    "Timed out waiting for backend MQTT SUBACK",
  );
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function publish(client: MqttClient, topic: string, message: string) {
  return timeout(
    new Promise<void>((resolve, reject) => {
      client.publish(topic, message, { qos: 1 }, (error) =>
        error ? reject(new Error("MQTT test publish failed")) : resolve(),
      );
    }),
    "Timed out publishing MQTT telemetry",
  );
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
async function waitForReadings(expected: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
    const rows = await dbClient.db
      .select({ id: readings.id })
      .from(readings)
      .where(inArray(readings.nodeId, [nodeId, inactiveNode]));
    if (rows.length === expected) {
      return rows;
    }
    // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${expected} telemetry rows`);
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
async function waitForFreshness(
  readFreshness: () => Promise<string | undefined>,
  expected: string,
) {
  const deadline = Date.now() + 10_000;
  let actual: string | undefined;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- Freshness changes asynchronously with MQTT and database state.
    actual = await readFreshness();
    if (actual === expected) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- Polling uses a bounded deadline for integration I/O.
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for freshness=${expected}; last value was ${actual}`);
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
async function expectReadingCountToStay(expected: number, durationMs: number) {
  const deadline = Date.now() + durationMs;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
    const rows = await dbClient.db
      .select({ id: readings.id })
      .from(readings)
      .where(inArray(readings.nodeId, [nodeId, inactiveNode]));
    expect(rows).toHaveLength(expected);
    // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
    await Bun.sleep(50);
  }
}

describe("MQTT telemetry to PostgreSQL", () => {
  beforeAll(async () => {
    const passwordHash = await Bun.password.hash(adminPassword, { algorithm: "argon2id" });
    await dbClient.db.insert(adminUsers).values({ username: adminUsername, passwordHash });
    // oxlint-disable-next-line one-var -- Login follows persisted admin creation.
    const login = await auth.login(adminUsername, adminPassword, "127.0.0.1");
    if (login.kind !== "success") {
      throw new Error("Could not create integration API session");
    }
    session.token = login.token;
    await dbClient.db.insert(nodes).values([
      { nodeId: freshnessNode, isActive: true },
      { nodeId, isActive: true },
      { nodeId: inactiveNode, isActive: false },
      { nodeId: humidityNode, isActive: true },
      { nodeId: concurrentHumidityNode, isActive: true },
      { nodeId: invalidHumidityNode, isActive: true },
      { nodeId: rollbackHumidityNode, isActive: true },
    ]);
    await Promise.all([
      waitForConnect(publisher),
      waitForConnect(ingestionClient),
      subscriptionReady,
    ]);
  }, 15_000);

  afterAll(async () => {
    try {
      await ingestion.stop();
    } catch {}
    try {
      if (publisher.connected) {
        await timeout(
          new Promise<void>((resolve) => publisher.end(false, {}, () => resolve())),
          "Timed out closing MQTT publisher",
        );
      }
    } catch {}
    try {
      await dbClient.db.delete(readings).where(eq(readings.nodeId, freshnessNode));
      await dbClient.db.delete(nodes).where(eq(nodes.nodeId, freshnessNode));
      await dbClient.db.delete(adminUsers).where(eq(adminUsers.username, adminUsername));
    } catch {}
    try {
      await dbClient.db
        .delete(alertEvents)
        .where(
          inArray(alertEvents.nodeId, [
            humidityNode,
            concurrentHumidityNode,
            invalidHumidityNode,
            rollbackHumidityNode,
          ]),
        );
    } catch {}
    try {
      await dbClient.db
        .delete(alerts)
        .where(
          inArray(alerts.nodeId, [
            humidityNode,
            concurrentHumidityNode,
            invalidHumidityNode,
            rollbackHumidityNode,
          ]),
        );
    } catch {}
    try {
      await dbClient.db
        .delete(readings)
        .where(
          inArray(readings.nodeId, [
            nodeId,
            inactiveNode,
            humidityNode,
            concurrentHumidityNode,
            invalidHumidityNode,
            rollbackHumidityNode,
          ]),
        );
    } catch {}
    try {
      await dbClient.db
        .delete(nodes)
        .where(
          inArray(nodes.nodeId, [
            nodeId,
            inactiveNode,
            humidityNode,
            concurrentHumidityNode,
            invalidHumidityNode,
            rollbackHumidityNode,
          ]),
        );
    } catch {}
    try {
      await dbClient.client.end();
    } catch {}
  });

  test("exposes freshness over the authenticated API across SUBACK, telemetry, stale, and reconnect", async () => {
    const request = () =>
        app.handle(
          new Request("http://localhost/api/nodes", {
            headers: { cookie: `session=${session.token}` },
          }),
        ),
      freshness = async () => {
        const response = await request(),
          body = (await response.json()) as {
            items: { nodeId: string; freshness: string }[];
          };
        expect(response.status).toBe(200);
        return body.items.find((item) => item.nodeId === freshnessNode)?.freshness;
      };

    await Promise.all([waitForConnect(ingestionClient), subscriptionReady]);
    await waitForFreshness(freshness, "no_telemetry");

    await publish(publisher, `granary/${freshnessNode}/telemetry`, payload(freshnessNode));
    // oxlint-disable-next-line one-var -- Ingestion polling starts only after the publish completes.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- Poll until asynchronous MQTT ingestion is committed.
      const [saved] = await dbClient.db
        .select({ nodeId: readings.nodeId })
        .from(readings)
        .where(eq(readings.nodeId, freshnessNode));
      if (saved) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- Polling uses a bounded deadline for integration I/O.
      await Bun.sleep(50);
    }
    await waitForFreshness(freshness, "fresh");

    await dbClient.db
      .update(nodes)
      .set({ lastSeenAt: new Date(Date.now() - NodesConstants.telemetryStaleAfterMs - 1) })
      .where(eq(nodes.nodeId, freshnessNode));
    await waitForFreshness(freshness, "stale");

    ingestionClient.stream?.destroy();
    await waitForFreshness(freshness, "unknown");
    await Promise.all([waitForConnect(ingestionClient), waitForSubscription(ingestionClient)]);
    await waitForFreshness(freshness, "stale");
  }, 30_000);

  test("persists active telemetry and ignores unknown/inactive nodes", async () => {
    const ingest = createIngestReading(store);
    await publish(publisher, `granary/${nodeId}/telemetry`, payload(nodeId));
    await waitForReadings(1);

    for (const nodeId of [unknownNode, inactiveNode]) {
      // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
      await expect(
        ingest(`granary/${nodeId}/telemetry`, Buffer.from(payload(nodeId)), new Date()),
      ).resolves.toEqual({
        status: "ignored",
        reason: "unknown_or_inactive_node",
      });
    }

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const rows = await waitForReadings(1);
    expect(rows).toHaveLength(1);
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const [saved] = await dbClient.db.select().from(readings).where(eq(readings.nodeId, nodeId));
    expect(saved).toMatchObject({
      nodeId,
      temperature: 23.5,
      humidity: 48,
      gas: 12,
      mode: "auto",
      state: "NORMAL",
      sensorOk: true,
    });

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const [active] = await dbClient.db
      .select({ lastSeenAt: nodes.lastSeenAt })
      .from(nodes)
      .where(eq(nodes.nodeId, nodeId));
    expect(active?.lastSeenAt).toBeInstanceOf(Date);
    await expectReadingCountToStay(1, 500);
  });

  test("applies humidity boundaries and alert lifecycle", async () => {
    await ingestHumidity(humidityNode, 99, false);
    await ingestHumidity(humidityNode, 80);
    expect(
      await dbClient.db.select().from(alerts).where(eq(alerts.nodeId, humidityNode)),
    ).toHaveLength(0);

    await ingestHumidity(humidityNode, 80.01);
    await ingestHumidity(humidityNode, 95);
    let rows = await dbClient.db.select().from(alerts).where(eq(alerts.nodeId, humidityNode));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "open", value: 80.01 });

    await ingestHumidity(humidityNode, 70);
    rows = await dbClient.db.select().from(alerts).where(eq(alerts.nodeId, humidityNode));
    expect(rows[0]?.status).toBe("open");

    // oxlint-disable-next-line prefer-destructuring -- Explicit indexing clarifies the selected result position.
    const firstAlert = rows[0];
    if (!firstAlert) {
      throw new Error("Expected open humidity alert");
    }
    await dbClient.db.update(alerts).set({ status: "ack" }).where(eq(alerts.id, firstAlert.id));
    await ingestHumidity(humidityNode, 69.99);
    await ingestHumidity(humidityNode, 80);
    await ingestHumidity(humidityNode, 81);

    rows = await dbClient.db.select().from(alerts).where(eq(alerts.nodeId, humidityNode));
    expect(rows).toHaveLength(2);
    expect(rows.map(({ status }) => status).sort()).toEqual(["open", "resolved"]);
    expect(rows.find(({ status }) => status === "resolved")?.resolvedAt).toBeInstanceOf(Date);
    expect(
      (
        await dbClient.db
          .select({ transition: alertEvents.transition })
          .from(alertEvents)
          .where(eq(alertEvents.nodeId, humidityNode))
      )
        .map(({ transition }) => transition)
        .sort(),
    ).toEqual(["opened", "opened", "resolved"]);
  });

  test("rejects out-of-range humidity without persisting a reading or alert", async () => {
    await expect(ingestHumidity(invalidHumidityNode, 101)).resolves.toMatchObject({
      status: "rejected",
    });
    expect(
      await dbClient.db.select().from(readings).where(eq(readings.nodeId, invalidHumidityNode)),
    ).toHaveLength(0);
    expect(
      await dbClient.db.select().from(alerts).where(eq(alerts.nodeId, invalidHumidityNode)),
    ).toHaveLength(0);
  });

  test("rolls back reading and alert when transition event persistence fails", async () => {
    await dbClient.db.execute(
      sql`ALTER TABLE alert_events ADD CONSTRAINT alert_events_integration_reject_open CHECK (transition <> 'opened') NOT VALID`,
    );
    try {
      await expect(ingestHumidity(rollbackHumidityNode, 95)).rejects.toThrow();
    } finally {
      await dbClient.db.execute(
        sql`ALTER TABLE alert_events DROP CONSTRAINT alert_events_integration_reject_open`,
      );
    }

    expect(
      await dbClient.db.select().from(readings).where(eq(readings.nodeId, rollbackHumidityNode)),
    ).toHaveLength(0);
    expect(
      await dbClient.db.select().from(alerts).where(eq(alerts.nodeId, rollbackHumidityNode)),
    ).toHaveLength(0);
    expect(
      await dbClient.db
        .select()
        .from(alertEvents)
        .where(eq(alertEvents.nodeId, rollbackHumidityNode)),
    ).toHaveLength(0);
  });

  test("serializes concurrent high-humidity readings into one active alert", async () => {
    await Promise.all(Array.from({ length: 8 }, () => ingestHumidity(concurrentHumidityNode, 85)));

    const savedAlerts = await dbClient.db
        .select()
        .from(alerts)
        .where(eq(alerts.nodeId, concurrentHumidityNode)),
      savedReadings = await dbClient.db
        .select()
        .from(readings)
        .where(eq(readings.nodeId, concurrentHumidityNode)),
      savedEvents = await dbClient.db
        .select({ transition: alertEvents.transition })
        .from(alertEvents)
        .where(eq(alertEvents.nodeId, concurrentHumidityNode));
    expect(savedAlerts).toHaveLength(1);
    expect(savedAlerts[0]?.status).toBe("open");
    expect(savedReadings).toHaveLength(8);
    expect(savedEvents).toEqual([{ transition: "opened" }]);
  });
});
