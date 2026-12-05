import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { describe, expect, test } from "bun:test";
import { pino } from "pino";
import type { MqttClient } from "mqtt";

import {
  MAX_QUEUED_TELEMETRY,
  startTelemetryIngestion,
  TELEMETRY_TOPIC,
} from "../../../src/infrastructure/mqtt/telemetry-client.ts";
import type { IngestReadingResult } from "../../../src/modules/readings/ingest-reading.ts";

interface SubscriptionGrant {
  topic: string;
  qos: number;
}
type SubscriptionCallback = (error: Error | null, granted?: SubscriptionGrant[]) => void;

class FakeMqttClient extends EventEmitter {
  options: { resubscribe?: boolean } = { resubscribe: true };
  subscriptions: { topic: string; options: { qos: 0 } }[] = [];
  subscriptionCallbacks: SubscriptionCallback[] = [];
  ended = false;
  endForce?: boolean;
  endCallback?: () => void;
  endCalls: { force: boolean; callback: () => void }[] = [];
  subscribeError?: Error;
  autoReplyToSubscribe = true;

  subscribe(topic: string, options: { qos: 0 }, callback: SubscriptionCallback) {
    this.subscriptions.push({ topic, options });
    this.subscriptionCallbacks.push(callback);
    if (this.autoReplyToSubscribe) {
      callback(this.subscribeError ?? null, this.subscribeError ? undefined : [{ topic, qos: 0 }]);
    }
  }

  end(force: boolean, _options: object, callback: () => void) {
    this.ended = true;
    this.endForce = force;
    this.endCallback = callback;
    this.endCalls.push({ force, callback });
  }

  emitMessage(topic: string, payload = Buffer.from("{}")) {
    this.emit("message", topic, payload);
  }

  asMqttClient() {
    return this as unknown as MqttClient;
  }
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function createLogger() {
  const lines: string[] = [],
    stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
  return { logger: pino({ level: "trace" }, stream), lines };
}

const saved: IngestReadingResult = { status: "saved", receivedAt: new Date(0) },
  tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("MQTT telemetry ingestion", () => {
  test("subscribes on connect and reconnect and reports connection events", () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    expect(ingestion.isConnected()).toBe(false);
    client.emit("connect");
    expect(ingestion.isConnected()).toBe(true);
    client.emit("reconnect");
    expect(ingestion.isConnected()).toBe(false);
    client.emit("connect");
    expect(ingestion.isConnected()).toBe(true);
    client.emit("offline");
    expect(ingestion.isConnected()).toBe(false);
    client.emit("connect");
    expect(ingestion.isConnected()).toBe(true);
    client.emit("close");
    expect(ingestion.isConnected()).toBe(false);
    expect(client.subscriptions).toEqual([
      { topic: TELEMETRY_TOPIC, options: { qos: 0 } },
      { topic: TELEMETRY_TOPIC, options: { qos: 0 } },
      { topic: TELEMETRY_TOPIC, options: { qos: 0 } },
    ]);
    expect(client.options.resubscribe).toBe(false);
    expect(lines.join("")).toContain("mqtt.reconnecting");
  });

  test("marks observability only after a successful SUBACK with the requested grant", () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    client.autoReplyToSubscribe = false;
    client.emit("connect");
    expect(ingestion.isConnected()).toBe(false);
    client.subscriptionCallbacks[0]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(true);
  });

  test("does not mark observability for rejected or mismatched SUBACK grants", () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    client.autoReplyToSubscribe = false;
    client.emit("connect");
    client.subscriptionCallbacks[0]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 128 }]);
    expect(ingestion.isConnected()).toBe(false);
    client.emit("connect");
    client.subscriptionCallbacks[1]?.(null, [{ topic: "granary/+/status", qos: 0 }]);
    expect(ingestion.isConnected()).toBe(false);
  });

  test("ignores a late SUBACK from an earlier connection generation", () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    client.autoReplyToSubscribe = false;
    client.emit("connect");
    client.emit("offline");
    client.emit("connect");
    client.subscriptionCallbacks[0]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(false);
    client.subscriptionCallbacks[1]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(true);
    client.emit("reconnect");
    client.subscriptionCallbacks[1]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(false);
  });

  test("stop resets confirmed observability and invalidates pending SUBACK callbacks", async () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    client.autoReplyToSubscribe = false;
    client.emit("connect");
    client.subscriptionCallbacks[0]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(true);
    // oxlint-disable-next-line one-var -- Stop begins after confirming the connected precondition.
    const stopping = ingestion.stop();
    expect(ingestion.isConnected()).toBe(false);
    client.subscriptionCallbacks[0]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(false);
    client.endCallback?.();
    await stopping;
  });

  test("stop invalidates an outstanding SUBACK", async () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    client.autoReplyToSubscribe = false;
    client.emit("connect");
    // oxlint-disable-next-line one-var -- Stop begins after creating the pending SUBACK precondition.
    const stopping = ingestion.stop();
    client.subscriptionCallbacks[0]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(false);
    client.endCallback?.();
    await stopping;
  });

  test("reports subscribe and broker errors without logging secret-bearing error text", () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger(),
      ingestion = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger);
    client.autoReplyToSubscribe = false;
    client.emit("connect");
    client.subscriptionCallbacks[0]?.(new Error("mqtt://user:password@broker"), undefined);
    expect(ingestion.isConnected()).toBe(false);
    client.emit("connect");
    client.subscriptionCallbacks[1]?.(null, [{ topic: TELEMETRY_TOPIC, qos: 0 }]);
    expect(ingestion.isConnected()).toBe(true);
    client.emit("error", new Error("mqtt://user:password@broker"));
    expect(ingestion.isConnected()).toBe(true);
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const output = lines.join("");
    expect(output).toContain("mqtt.subscribe_failed");
    expect(output).toContain("mqtt.connection_error");
    expect(output).not.toContain("password");
  });

  test("ingests matching telemetry and ignores other topics", async () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger(),
      received: string[] = [];
    startTelemetryIngestion(
      client.asMqttClient(),
      async (topic) => {
        received.push(topic);
        return saved;
      },
      logger,
    );
    client.emitMessage("granary/a/status");
    client.emitMessage("granary/a/telemetry");
    await tick();
    expect(received).toEqual(["granary/a/telemetry"]);
  });

  test("logs rejected telemetry and inactive-node outcomes", async () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger();
    let calls = 0;
    startTelemetryIngestion(
      client.asMqttClient(),
      async () =>
        ++calls === 1
          ? { status: "rejected", reason: "invalid_telemetry" }
          : { status: "ignored", reason: "unknown_or_inactive_node" },
      logger,
    );
    client.emitMessage("granary/a/telemetry");
    client.emitMessage("granary/a/telemetry");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines.join(" ")).toContain("mqtt.telemetry.rejected");
    expect(lines.join(" ")).toContain("mqtt.telemetry.ignored");
  });

  test("bounds the waiting queue, logs the number dropped and drains accepted work on stop", async () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger();
    let release!: () => void;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    let ingested = 0;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const adapter = startTelemetryIngestion(
      client.asMqttClient(),
      async () => {
        ingested++;
        if (ingested === 1) {
          await gate;
        }
        return saved;
      },
      logger,
    );
    client.emitMessage("granary/a/telemetry");
    for (let i = 0; i < MAX_QUEUED_TELEMETRY + 2; i++) {
      client.emitMessage("granary/a/telemetry");
    }
    expect(lines.join("")).toContain("mqtt.telemetry.queue_full");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const stopping = adapter.stop();
    release();
    await tick();
    client.endCallback?.();
    await stopping;
    expect(ingested).toBe(MAX_QUEUED_TELEMETRY + 1);
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const dropEvents = lines
      .map((line) => JSON.parse(line))
      .filter(
        (line) =>
          line.event === "mqtt.telemetry.queue_full" || line.event === "mqtt.telemetry.dropped",
      );
    expect(dropEvents.reduce((total, event) => total + event.droppedCount, 0)).toBe(2);
    expect(client.ended).toBe(true);
    expect(client.listenerCount("error")).toBe(0);
  });

  test("preserves the MQTT receive timestamp while a message waits in the queue", async () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger();
    let release!: () => void;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      receiveWindows: [number, number][] = [],
      receivedAt: Date[] = [];
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    let calls = 0;
    startTelemetryIngestion(
      client.asMqttClient(),
      async (_topic, _payload, timestamp) => {
        receivedAt.push(timestamp);
        calls++;
        if (calls === 1) {
          await gate;
        }
        return saved;
      },
      logger,
    );
    client.emitMessage("granary/a/telemetry");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const before = Date.now();
    client.emitMessage("granary/a/telemetry");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const after = Date.now();
    receiveWindows.push([before, after]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await tick();
    expect(receivedAt).toHaveLength(2);
    // oxlint-disable-next-line one-var, prefer-destructuring -- Separate declarations preserve test setup/act/assert phases. Explicit indexing clarifies the selected result position.
    const queuedTimestamp = receivedAt[1],
      // oxlint-disable-next-line prefer-destructuring -- Explicit indexing clarifies the selected result position.
      receiveWindow = receiveWindows[0];
    if (!queuedTimestamp || !receiveWindow) {
      throw new Error("Expected queued timestamp and receive window");
    }
    expect(queuedTimestamp.getTime()).toBeGreaterThanOrEqual(receiveWindow[0]);
    expect(queuedTimestamp.getTime()).toBeLessThanOrEqual(receiveWindow[1]);
  });

  test("forces MQTT shutdown after the drain timeout and logs the timeout", async () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger(),
      adapter = startTelemetryIngestion(
        client.asMqttClient(),
        () => new Promise(() => {}),
        logger,
        5,
      );
    client.emitMessage("granary/a/telemetry");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const stopping = adapter.stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(client.endForce).toBe(true);
    expect(lines.join("")).toContain("mqtt.shutdown.drain_timeout");
    client.endCallback?.();
    await stopping;
  });

  test("forces close after end timeout and retains the error listener until forced close", async () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger(),
      adapter = startTelemetryIngestion(client.asMqttClient(), async () => saved, logger, 5),
      stopping = adapter.stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines.join(" ")).toContain("mqtt.shutdown.end_timeout");
    expect(client.endCalls.map((call) => call.force)).toEqual([false, true]);
    expect(client.listenerCount("error")).toBe(1);
    // oxlint-disable-next-line one-var, prefer-destructuring -- Separate declarations preserve test setup/act/assert phases. Explicit indexing clarifies the selected result position.
    const forcedEnd = client.endCalls[1];
    if (!forcedEnd) {
      throw new Error("Expected forced MQTT end call");
    }
    forcedEnd.callback();
    await stopping;
    expect(client.listenerCount("error")).toBe(0);
  });

  test("keeps the error listener until client.end completes and ignores messages after stop", async () => {
    const client = new FakeMqttClient(),
      { logger } = createLogger();
    let ingested = 0;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const adapter = startTelemetryIngestion(
        client.asMqttClient(),
        async () => {
          ingested++;
          return saved;
        },
        logger,
      ),
      stopping = adapter.stop();
    expect(client.listenerCount("error")).toBe(1);
    expect(client.listenerCount("message")).toBe(0);
    client.emitMessage("granary/a/telemetry");
    client.emit("error", new Error("secret"));
    client.endCallback?.();
    await stopping;
    expect(ingested).toBe(0);
    expect(client.listenerCount("error")).toBe(0);
  });

  test("catches ingestion failure and logs no thrown message", async () => {
    const client = new FakeMqttClient(),
      { logger, lines } = createLogger();
    startTelemetryIngestion(
      client.asMqttClient(),
      async () => {
        throw new Error("password=secret");
      },
      logger,
    );
    client.emitMessage("granary/a/telemetry");
    await tick();
    expect(lines.join("")).toContain("mqtt.telemetry.ingest_failed");
    expect(lines.join("")).not.toContain("secret");
  });
});
