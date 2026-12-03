import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import { connect, type MqttClient } from "mqtt";

import { createDbClient } from "../../src/infrastructure/db/client.ts";
import { nodes, readings } from "../../src/infrastructure/db/schema.ts";
import { createTelemetryStore } from "../../src/infrastructure/db/telemetry-store.ts";
import { startTelemetryIngestion } from "../../src/infrastructure/mqtt/telemetry-client.ts";
import { createLogger } from "../../src/infrastructure/logging/logger.ts";
import { createIngestReading } from "../../src/modules/readings/ingest-reading.ts";

const databaseUrl = Bun.env.TEST_DATABASE_URL;
const mqttUrl = Bun.env.TEST_MQTT_URL;
const backendUsername = Bun.env.TEST_MQTT_USERNAME;
const backendPassword = Bun.env.TEST_MQTT_PASSWORD;
const activeNode = Bun.env.TEST_NODE_ID;
const nodePassword = Bun.env.TEST_NODE_PASSWORD;
if (
  !databaseUrl ||
  !mqttUrl ||
  !backendUsername ||
  !backendPassword ||
  !activeNode ||
  !nodePassword ||
  Bun.env.TEST_DATABASE_ISOLATED !== "true" ||
  Bun.env.TEST_DATABASE_MIGRATED !== "true"
) {
  throw new Error(
    "Integration test requires TEST_DATABASE_URL, TEST_MQTT_URL, TEST_MQTT_USERNAME, TEST_MQTT_PASSWORD, TEST_NODE_ID, TEST_NODE_PASSWORD, TEST_DATABASE_ISOLATED=true, and TEST_DATABASE_MIGRATED=true; provision isolated services and apply migrations separately",
  );
}

const databaseName = new URL(databaseUrl).pathname.slice(1);
if (!databaseName.endsWith("_test")) {
  throw new Error(
    "Refusing integration test: TEST_DATABASE_URL database must end in _test",
  );
}

const nodeId = activeNode;
const dbClient = createDbClient(databaseUrl);
const store = createTelemetryStore(dbClient.db);
const ingestionClient = connect(mqttUrl, {
  username: backendUsername,
  password: backendPassword,
  connectTimeout: 10_000,
});
const subscriptionReady = waitForSubscription(ingestionClient);
const ingestion = startTelemetryIngestion(
  ingestionClient,
  createIngestReading(store),
  createLogger({ environment: "test", logLevel: "fatal" }),
);
const publisher = connect(mqttUrl, {
  username: nodeId,
  password: nodePassword,
  connectTimeout: 10_000,
});
const inactiveNode = `integration-inactive-${crypto.randomUUID()}`;
const unknownNode = `integration-unknown-${crypto.randomUUID()}`;

const payload = (nodeId: string) =>
  JSON.stringify({
    node_id: nodeId,
    temperature: 23.5,
    humidity: 48,
    gas: 12,
    fan: 0,
    buzzer: 0,
    mode: "auto",
    state: "NORMAL",
    sensor_ok: true,
    rssi: -60,
    uptime: 120,
  });

function timeout<T>(promise: Promise<T>, message: string, ms = 10_000) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(message)), ms),
    ),
  ]);
}

function waitForConnect(client: MqttClient) {
  return timeout(
    new Promise<void>((resolve, reject) => {
      if (client.connected) return resolve();
      client.once("connect", () => resolve());
      client.once("error", () =>
        reject(new Error("MQTT client connection failed")),
      );
    }),
    "Timed out waiting for MQTT connection",
  );
}

function waitForSubscription(client: MqttClient) {
  return timeout(
    new Promise<void>((resolve, reject) => {
      let subscribeSent = false;
      const onPacketSend = (packet: { cmd: string }) => {
        if (packet.cmd === "subscribe") subscribeSent = true;
      };
      const onPacketReceive = (packet: { cmd: string }) => {
        if (subscribeSent && packet.cmd === "suback") {
          cleanup();
          resolve();
        }
      };
      const onError = () => {
        cleanup();
        reject(new Error("Backend MQTT subscription failed"));
      };
      const cleanup = () => {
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

async function waitForReadings(expected: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await dbClient.db
      .select({ id: readings.id })
      .from(readings)
      .where(inArray(readings.nodeId, [nodeId, inactiveNode]));
    if (rows.length === expected) return rows;
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${expected} telemetry rows`);
}

async function expectReadingCountToStay(expected: number, durationMs: number) {
  const deadline = Date.now() + durationMs;
  while (Date.now() < deadline) {
    const rows = await dbClient.db
      .select({ id: readings.id })
      .from(readings)
      .where(inArray(readings.nodeId, [nodeId, inactiveNode]));
    expect(rows).toHaveLength(expected);
    await Bun.sleep(50);
  }
}

describe("MQTT telemetry to PostgreSQL", () => {
  beforeAll(async () => {
    await dbClient.db.insert(nodes).values([
      { nodeId, isActive: true },
      { nodeId: inactiveNode, isActive: false },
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
          new Promise<void>((resolve) =>
            publisher.end(false, {}, () => resolve()),
          ),
          "Timed out closing MQTT publisher",
        );
      }
    } catch {}
    try {
      await dbClient.db
        .delete(readings)
        .where(inArray(readings.nodeId, [activeNode, inactiveNode]));
    } catch {}
    try {
      await dbClient.db
        .delete(nodes)
        .where(inArray(nodes.nodeId, [activeNode, inactiveNode]));
    } catch {}
    try {
      await dbClient.client.end();
    } catch {}
  });

  test("persists active telemetry and ignores unknown/inactive nodes", async () => {
    const ingest = createIngestReading(store);
    await publish(publisher, `granary/${nodeId}/telemetry`, payload(nodeId));
    await waitForReadings(1);

    for (const nodeId of [unknownNode, inactiveNode]) {
      await expect(
        ingest(
          `granary/${nodeId}/telemetry`,
          Buffer.from(payload(nodeId)),
          new Date(),
        ),
      ).resolves.toEqual({
        status: "ignored",
        reason: "unknown_or_inactive_node",
      });
    }

    const rows = await waitForReadings(1);
    expect(rows).toHaveLength(1);
    const [saved] = await dbClient.db
      .select()
      .from(readings)
      .where(eq(readings.nodeId, nodeId));
    expect(saved).toMatchObject({
      nodeId,
      temperature: 23.5,
      humidity: 48,
      gas: 12,
      mode: "auto",
      state: "NORMAL",
      sensorOk: true,
    });

    const [active] = await dbClient.db
      .select({ lastSeenAt: nodes.lastSeenAt })
      .from(nodes)
      .where(eq(nodes.nodeId, nodeId));
    expect(active?.lastSeenAt).toBeInstanceOf(Date);
    await expectReadingCountToStay(1, 500);
  });
});
