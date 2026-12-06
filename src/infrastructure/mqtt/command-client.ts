import { connect, type IClientOptions } from "mqtt";
import type { Logger } from "pino";
import { PublishOutcomeUnknown, type CommandPublisher } from "../../modules/commands/service.ts";
import { parseMockAck } from "./mock-ack.ts";
import { closeMqttBounded, drainPendingAcks } from "./command-shutdown.ts";

const ACK_TOPIC = "granary/+/mock/ack",
  PUBLISH_ACK_TIMEOUT_MS = 5_000,
  ACK_DRAIN_TIMEOUT_MS = 5_000,
  MQTT_CLOSE_TIMEOUT_MS = 5_000;

// oxlint-disable-next-line max-params, one-var -- Broker credentials/options and ACK handler are explicit runtime dependencies.
export const connectCommandMqtt = (
  brokerUrl: string,
  onPong: (nodeId: string, commandId: string) => Promise<boolean>,
  logger: Logger,
  options?: IClientOptions,
) => {
  const client = connect(brokerUrl, options);
  client.options.resubscribe = false;
  let connected = false,
    stopping = false,
    connectionGeneration = 0,
    stopPromise: Promise<void> | undefined;
  // oxlint-disable-next-line one-var -- ACK work tracking is created after mutable connection state.
  const pendingAcks = new Set<Promise<unknown>>();
  // oxlint-disable-next-line one-var -- Publisher captures the current connection state.
  const publisher: CommandPublisher = {
      publish: (topic, payload, publishOptions) =>
        new Promise((resolve, reject) => {
          if (!connected || !/^granary\/[^/]+\/mock\/cmd$/.test(topic)) {
            reject(new Error("MQTT unavailable"));
            return;
          }
          const timeout = setTimeout(
            () => reject(new PublishOutcomeUnknown("MQTT publish callback timed out")),
            PUBLISH_ACK_TIMEOUT_MS,
          );
          client.publish(topic, payload, publishOptions, (error) => {
            clearTimeout(timeout);
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        }),
    },
    onConnect = () => {
      const generation = ++connectionGeneration;
      connected = false;
      client.subscribe(ACK_TOPIC, { qos: 1 }, (error, granted) => {
        if (generation !== connectionGeneration) {
          return;
        }
        connected =
          !error &&
          granted?.length === 1 &&
          granted[0]?.topic === ACK_TOPIC &&
          granted[0].qos === 1;
        if (!connected) {
          logger.error(
            { event: "mqtt.command_ack_subscribe_failed" },
            "MQTT command ACK subscription failed",
          );
        }
      });
    },
    onDown = () => {
      connectionGeneration++;
      connected = false;
    },
    onError = () =>
      logger.error({ event: "mqtt.command_connection_error" }, "MQTT command client error"),
    onMessage = (topic: string, payload: Buffer) => {
      const ack = parseMockAck(topic, payload);
      if (!ack || stopping) {
        return;
      }
      // oxlint-disable-next-line one-var -- Track the async persistence operation before returning from the event callback.
      const pending = Promise.resolve()
        .then(() => onPong(ack.nodeId, ack.commandId))
        .catch(() => {
          logger.error(
            { event: "mqtt.command_ack_persist_failed" },
            "MQTT command ACK persistence failed",
          );
        });
      pendingAcks.add(pending);
      void pending.then(() => pendingAcks.delete(pending));
    };
  client.on("connect", onConnect);
  client.on("reconnect", onDown);
  client.on("offline", onDown);
  client.on("close", onDown);
  client.on("error", onError);
  client.on("message", onMessage);
  return {
    publisher,
    stop() {
      if (stopPromise) {
        return stopPromise;
      }
      stopping = true;
      connectionGeneration++;
      connected = false;
      client.removeListener("connect", onConnect);
      client.removeListener("reconnect", onDown);
      client.removeListener("offline", onDown);
      client.removeListener("close", onDown);
      client.removeListener("message", onMessage);
      stopPromise = (async () => {
        const drained = await drainPendingAcks(pendingAcks, ACK_DRAIN_TIMEOUT_MS);
        if (!drained) {
          logger.warn(
            { event: "mqtt.command_ack_drain_timeout", timeoutMs: ACK_DRAIN_TIMEOUT_MS },
            "MQTT command ACK persistence did not drain before shutdown",
          );
        }
        // oxlint-disable-next-line one-var -- Drain result is handled before initiating bounded broker close.
        const graceful = await closeMqttBounded(
          (force, done) => client.end(force, {}, () => done()),
          MQTT_CLOSE_TIMEOUT_MS,
        );
        if (!graceful) {
          logger.error(
            { event: "mqtt.command_close_timeout", timeoutMs: MQTT_CLOSE_TIMEOUT_MS },
            "MQTT command client required forced shutdown",
          );
        }
        client.removeListener("error", onError);
      })();
      return stopPromise;
    },
  };
};
