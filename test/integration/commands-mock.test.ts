import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { connect, type MqttClient } from "mqtt";
import { requireDataAndMqttTestConfig } from "./require-isolated-config.ts";

const { mqttUrl, backendUsername, backendPassword, nodeId, nodePassword } =
    requireDataAndMqttTestConfig(),
  commandTopic = `granary/${nodeId}/mock/cmd`,
  ackTopic = `granary/${nodeId}/mock/ack`,
  backend = connect(mqttUrl, {
    username: backendUsername,
    password: backendPassword,
    connectTimeout: 10_000,
  }),
  mockNode = connect(mqttUrl, {
    username: nodeId,
    password: nodePassword,
    connectTimeout: 10_000,
  });

// oxlint-disable-next-line func-style -- This test-only node simulator is a local helper.
function waitForConnect(client: MqttClient) {
  return new Promise<void>((resolve, reject) => {
    if (client.connected) {
      resolve();
      return;
    }
    client.once("connect", () => resolve());
    client.once("error", () => reject(new Error("Mock command MQTT connection failed")));
  });
}

// oxlint-disable-next-line func-style -- Keeps the test bounded when the isolated broker is unavailable.
function withTimeout<T>(promise: Promise<T>, description: string) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), 10_000),
    ),
  ]);
}

// oxlint-disable-next-line func-style -- Fails if any message reaches a subscriber across node ACL boundaries.
function expectNoMessage(client: MqttClient, topic: string, action: () => Promise<void>) {
  return new Promise<void>((resolve, reject) => {
    // oxlint-disable-next-line prefer-const -- Timer and settled state change as publish/delivery race.
    let timer: ReturnType<typeof setTimeout> | undefined,
      settled = false;
    const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
        }
        client.removeListener("message", onMessage);
      },
      onMessage = (receivedTopic: string) => {
        if (receivedTopic === topic && !settled) {
          settled = true;
          cleanup();
          reject(new Error(`Unexpected cross-node MQTT delivery on ${topic}`));
        }
      };
    client.on("message", onMessage);
    action().then(
      () => {
        if (settled) {
          return;
        }
        timer = setTimeout(() => {
          settled = true;
          cleanup();
          resolve();
        }, 500);
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error("Cross-node MQTT publish failed"));
      },
    );
  });
}

// oxlint-disable-next-line func-style -- Publishes only no-retain test messages to the isolated broker.
function publish(client: MqttClient, topic: string, payload: string) {
  return withTimeout(
    new Promise<void>((resolve, reject) => {
      client.publish(topic, payload, { qos: 1, retain: false }, (error) =>
        error ? reject(new Error("MQTT test publish failed")) : resolve(),
      );
    }),
    `publish to ${topic}`,
  );
}

// oxlint-disable-next-line func-style -- This helper represents a node with no hardware attached.
function startMockNode(client: MqttClient) {
  client.on("message", (topic, payload) => {
    if (topic !== commandTopic) {
      return;
    }
    let command: unknown;
    try {
      command = JSON.parse(payload.toString());
    } catch {
      return;
    }
    if (
      typeof command !== "object" ||
      command === null ||
      !("command_id" in command) ||
      typeof command.command_id !== "string" ||
      !("type" in command) ||
      command.type !== "ping"
    ) {
      return;
    }
    client.publish(ackTopic, JSON.stringify({ command_id: command.command_id, status: "pong" }), {
      qos: 1,
      retain: false,
    });
  });
  return new Promise<void>((resolve, reject) => {
    client.subscribe(commandTopic, { qos: 1 }, (error) =>
      error ? reject(new Error("Mock node command subscription failed")) : resolve(),
    );
  });
}

describe("mock node ping over isolated MQTT", () => {
  beforeAll(async () => {
    await Promise.all([waitForConnect(backend), waitForConnect(mockNode)]);
    await startMockNode(mockNode);
    await new Promise<void>((resolve, reject) => {
      backend.subscribe("granary/+/mock/ack", { qos: 1 }, (error) =>
        error ? reject(new Error("Backend mock ack subscription failed")) : resolve(),
      );
    });
  });

  afterAll(() => {
    backend.end(true);
    mockNode.end(true);
  });

  test("answers ping with pong without retaining command or ack", async () => {
    const commandId = crypto.randomUUID();
    // oxlint-disable-next-line one-var -- Each promise owns its listener lifecycle.
    const ack = new Promise<{ payload: unknown; retained: boolean }>((resolve, reject) => {
      const onMessage = (topic: string, payload: Buffer, packet: { retain: boolean }) => {
          if (topic !== ackTopic) {
            return;
          }
          mockNode.removeListener("error", onError);
          resolve({ payload: JSON.parse(payload.toString()), retained: packet.retain });
        },
        onError = () => {
          backend.removeListener("message", onMessage);
          reject(new Error("Mock node MQTT connection failed"));
        };
      backend.on("message", onMessage);
      mockNode.once("error", onError);
    });

    // oxlint-disable-next-line one-var -- Each promise owns its listener lifecycle.
    const commandPacket = new Promise<boolean>((resolve, reject) => {
      const onMessage = (topic: string, _payload: Buffer, packet: { retain: boolean }) => {
          if (topic === commandTopic) {
            backend.removeListener("error", onError);
            resolve(packet.retain);
          }
        },
        onError = () => {
          mockNode.removeListener("message", onMessage);
          reject(new Error("Backend MQTT connection failed"));
        };
      mockNode.on("message", onMessage);
      backend.once("error", onError);
    });

    await new Promise<void>((resolve, reject) => {
      backend.publish(
        commandTopic,
        JSON.stringify({ command_id: commandId, type: "ping" }),
        { qos: 1, retain: false },
        (error) => (error ? reject(new Error("Mock ping publish failed")) : resolve()),
      );
    });

    // oxlint-disable-next-line one-var -- Await result is intentionally declared after publish completes.
    const [receivedCommandRetained, receivedAck] = await withTimeout(
      Promise.all([commandPacket, ack]),
      "mock ping and pong",
    );
    expect(receivedCommandRetained).toBe(false);
    expect(receivedAck).toEqual({
      payload: { command_id: commandId, status: "pong" },
      retained: false,
    });
  });

  test("broker suppresses cross-node command and ack delivery despite subscription acceptance", async () => {
    const otherNodeId = `${nodeId}-other`,
      otherCommandTopic = `granary/${otherNodeId}/mock/cmd`,
      otherAckTopic = `granary/${otherNodeId}/mock/ack`;
    await new Promise<void>((resolve, reject) => {
      mockNode.subscribe(otherCommandTopic, { qos: 1 }, (error) =>
        error ? reject(new Error("Cross-node command subscription request failed")) : resolve(),
      );
    });

    await expectNoMessage(mockNode, otherCommandTopic, () =>
      publish(
        backend,
        otherCommandTopic,
        JSON.stringify({ command_id: crypto.randomUUID(), type: "ping" }),
      ),
    );
    await expectNoMessage(backend, otherAckTopic, () =>
      publish(
        mockNode,
        otherAckTopic,
        JSON.stringify({ command_id: crypto.randomUUID(), status: "pong" }),
      ),
    );
  });
});
