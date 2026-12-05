import { connect, type IClientOptions, type MqttClient } from "mqtt";
import type { Logger } from "pino";

import type { IngestReadingResult } from "../../modules/readings/ingest-reading.ts";

// oxlint-disable-next-line one-var -- Public MQTT topic and queue limits remain separate named constants.
export const TELEMETRY_TOPIC = "granary/+/telemetry";
// oxlint-disable-next-line one-var -- Queue capacity is an independent operational limit.
export const MAX_QUEUED_TELEMETRY = 100;
// oxlint-disable-next-line one-var -- Shutdown timeout is an independent operational limit.
export const MQTT_SHUTDOWN_TIMEOUT_MS = 5_000;

type IngestReading = (
  topic: string,
  payload: Uint8Array,
  receivedAt: Date,
) => Promise<IngestReadingResult>;
interface QueuedMessage {
  topic: string;
  payload: Buffer;
  receivedAt: Date;
}

// oxlint-disable-next-line one-var, max-params -- Oxfmt's const-arrow output triggers one-var; keep ingestion as a standalone public API with its dependencies explicit.
export const startTelemetryIngestion = (
  client: MqttClient,
  ingest: IngestReading,
  logger: Logger,
  shutdownTimeoutMs = MQTT_SHUTDOWN_TIMEOUT_MS,
) => {
  client.options.resubscribe = false;
  const queue: QueuedMessage[] = [];
  let stopping = false,
    active = false,
    brokerConnected = false,
    droppedSinceLog = 0,
    queueFullLogged = false,
    connectionGeneration = 0,
    stopPromise: Promise<void> | undefined,
    resolveDrain: (() => void) | undefined;

  // oxlint-disable-next-line one-var -- Queue callbacks have distinct state transitions and lifetimes.
  const logDropped = () => {
      if (droppedSinceLog === 0) {
        return;
      }
      logger.warn(
        { event: "mqtt.telemetry.dropped", droppedCount: droppedSinceLog },
        "MQTT telemetry dropped because the bounded queue is full or shutdown expired",
      );
      droppedSinceLog = 0;
      queueFullLogged = false;
    },
    drain = () => {
      if (active) {
        return;
      }
      const message = queue.shift();
      if (!message) {
        logDropped();
        if (stopping) {
          resolveDrain?.();
        }
        return;
      }

      queueFullLogged = false;
      logDropped();
      active = true;
      void ingest(message.topic, message.payload, message.receivedAt)
        .then((result) => {
          if (result.status === "rejected") {
            logger.warn(
              { event: "mqtt.telemetry.rejected", reason: result.reason },
              "MQTT telemetry rejected",
            );
          } else if (result.status === "ignored") {
            logger.warn(
              { event: "mqtt.telemetry.ignored", reason: result.reason },
              "MQTT telemetry ignored",
            );
          }
        })
        .catch(() => {
          logger.error(
            { event: "mqtt.telemetry.ingest_failed" },
            "MQTT telemetry ingestion failed",
          );
        })
        .finally(() => {
          active = false;
          drain();
        });
    },
    onConnect = () => {
      const generation = ++connectionGeneration;
      brokerConnected = false;
      logger.info({ event: "mqtt.connected" }, "MQTT connected");
      client.subscribe(TELEMETRY_TOPIC, { qos: 0 }, (error, granted) => {
        if (generation !== connectionGeneration) {
          return;
        }
        if (
          error ||
          !granted ||
          granted.length !== 1 ||
          granted[0]?.topic !== TELEMETRY_TOPIC ||
          granted[0].qos !== 0
        ) {
          logger.error({ event: "mqtt.subscribe_failed" }, "MQTT telemetry subscription failed");
          return;
        }
        brokerConnected = true;
      });
    },
    onReconnect = () => {
      connectionGeneration++;
      brokerConnected = false;
      logger.info({ event: "mqtt.reconnecting" }, "MQTT reconnecting");
    },
    onUnavailable = () => {
      connectionGeneration++;
      brokerConnected = false;
    },
    onError = (_error: Error) =>
      logger.error({ event: "mqtt.connection_error" }, "MQTT connection error"),
    onMessage = (topic: string, payload: Buffer) => {
      if (stopping || !/^granary\/[^/]+\/telemetry$/.test(topic)) {
        return;
      }
      const receivedAt = new Date();
      if (queue.length >= MAX_QUEUED_TELEMETRY) {
        droppedSinceLog++;
        if (!queueFullLogged) {
          logger.warn(
            { event: "mqtt.telemetry.queue_full", droppedCount: 1 },
            "MQTT telemetry dropped because the bounded queue is full",
          );
          queueFullLogged = true;
          droppedSinceLog = 0;
        }
        return;
      }
      queue.push({ topic, payload, receivedAt });
      drain();
    };

  client.on("connect", onConnect);
  client.on("reconnect", onReconnect);
  client.on("error", onError);
  client.on("offline", onUnavailable);
  client.on("close", onUnavailable);
  client.on("message", onMessage);

  return {
    isConnected: () => brokerConnected,
    async stop() {
      if (stopPromise) {
        return stopPromise;
      }
      stopping = true;
      connectionGeneration++;
      brokerConnected = false;
      client.removeListener("connect", onConnect);
      client.removeListener("reconnect", onReconnect);
      client.removeListener("offline", onUnavailable);
      client.removeListener("close", onUnavailable);
      client.removeListener("message", onMessage);
      stopPromise = (async () => {
        let timedOut = false;
        if (active || queue.length) {
          timedOut = await new Promise<boolean>((resolve) => {
            const timeout = setTimeout(() => resolve(true), shutdownTimeoutMs);
            resolveDrain = () => {
              clearTimeout(timeout);
              resolve(false);
            };
          });
        }
        if (timedOut) {
          droppedSinceLog += queue.length;
          queue.length = 0;
          logDropped();
          logger.error(
            {
              event: "mqtt.shutdown.drain_timeout",
              timeoutMs: shutdownTimeoutMs,
            },
            "MQTT shutdown timed out while draining telemetry",
          );
        }
        const ended = await new Promise<boolean>((resolve) => {
          const timeout = setTimeout(() => resolve(false), shutdownTimeoutMs);
          client.end(timedOut, {}, () => {
            clearTimeout(timeout);
            resolve(true);
          });
        });
        if (!ended) {
          logger.error(
            {
              event: "mqtt.shutdown.end_timeout",
              timeoutMs: shutdownTimeoutMs,
            },
            "MQTT client shutdown timed out",
          );
          client.end(true, {}, () => client.removeListener("error", onError));
        } else {
          client.removeListener("error", onError);
        }
        logger.info({ event: "mqtt.stopped" }, "MQTT stopped");
      })();
      return stopPromise;
    },
  };
};

// oxlint-disable-next-line one-var, max-params -- Oxfmt's const-arrow output triggers one-var; keep the MQTT factory as a standalone public API.
export const connectTelemetryMqtt = (
  brokerUrl: string,
  ingest: IngestReading,
  logger: Logger,
  options?: IClientOptions,
) => startTelemetryIngestion(connect(brokerUrl, options), ingest, logger);
