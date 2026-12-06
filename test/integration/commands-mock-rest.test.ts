import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { connect, type MqttClient } from "mqtt";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  commands,
  adminUsers,
  appUsers,
  nodePermissions,
  userSessions,
} from "../../src/infrastructure/db/schema.ts";
import { connectCommandMqtt } from "../../src/infrastructure/mqtt/command-client.ts";
import { createLogger } from "../../src/infrastructure/logging/logger.ts";
import { createApp } from "../../src/app.ts";
import { createAuthServiceForDatabase } from "../../src/modules/auth/service.ts";
import { PgCommandsRepository } from "../../src/modules/commands/pg.ts";
import { CommandsService } from "../../src/modules/commands/service.ts";
import { PgNodesRepository } from "../../src/modules/nodes/pg.ts";
import { NodesService } from "../../src/modules/nodes/service.ts";
import { requireDataAndMqttTestConfig } from "./require-isolated-config.ts";

const { databaseUrl, mqttUrl, backendUsername, backendPassword, nodeId, nodePassword } =
    requireDataAndMqttTestConfig(),
  database = createDbClient(databaseUrl),
  commandRepository = new PgCommandsRepository(database.db),
  auth = createAuthServiceForDatabase(database.db),
  adminUsername = `commands-admin-${crypto.randomUUID()}`,
  adminPassword = "integration-only-password-long-enough",
  userUsername = `commands-write-${crypto.randomUUID()}`,
  userPassword = "integration-only-password-long-enough",
  commandClient = connectCommandMqtt(
    mqttUrl,
    (ackNodeId, commandId) => commandRepository.acknowledgePong(ackNodeId, commandId),
    createLogger({ environment: "test", logLevel: "fatal" }),
    { username: backendUsername, password: backendPassword, connectTimeout: 10_000 },
  ),
  mockNode = connect(mqttUrl, {
    username: nodeId,
    password: nodePassword,
    connectTimeout: 10_000,
  }),
  commandsService = new CommandsService(commandRepository, commandClient.publisher),
  nodesService = new NodesService(new PgNodesRepository(database.db)),
  app = createApp(
    auth,
    nodesService,
    "http://localhost",
    false,
    createLogger({ environment: "test", logLevel: "fatal" }),
    undefined,
    undefined,
    undefined,
    commandsService,
  ),
  nodeName = nodeId,
  commandTopic = `granary/${nodeName}/mock/cmd`,
  ackTopic = `granary/${nodeName}/mock/ack`;
let server: ReturnType<typeof app.listen> | undefined,
  adminToken = "",
  userToken = "",
  userId = "";

// oxlint-disable-next-line func-style -- Waits only for the dedicated integration broker clients.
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

// oxlint-disable-next-line func-style -- The mock node has no hardware and only answers ping.
function subscribeMockNode() {
  mockNode.on("message", (topic, payload) => {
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
    mockNode.publish(ackTopic, JSON.stringify({ command_id: command.command_id, status: "pong" }), {
      qos: 1,
      retain: false,
    });
  });
  return new Promise<void>((resolve, reject) => {
    mockNode.subscribe(commandTopic, { qos: 1 }, (error) =>
      error ? reject(new Error("Mock node command subscription failed")) : resolve(),
    );
  });
}

// oxlint-disable-next-line func-style -- Keep the REST poll bounded on broker/database failures.
async function waitForCommand(port: number, commandId: string, token: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- Polls the asynchronous MQTT ACK persistence.
    const response = await fetch(
      `http://127.0.0.1:${port}/api/nodes/${nodeName}/commands/${commandId}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (response.status === 200) {
      // oxlint-disable-next-line no-await-in-loop -- Read after each poll response.
      const body = (await response.json()) as { command: { result: string } };
      if (body.command.result === "pong") {
        return body.command;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- Short bounded delay between integration polls.
    await Bun.sleep(50);
  }
  throw new Error("Timed out waiting for REST command result=pong");
}

describe("mock ping REST command integration", () => {
  beforeAll(async () => {
    const adminHash = await Bun.password.hash(adminPassword, { algorithm: "argon2id" }),
      userHash = await Bun.password.hash(userPassword, { algorithm: "argon2id" });
    await database.db
      .insert(adminUsers)
      .values({ username: adminUsername, passwordHash: adminHash });
    // oxlint-disable-next-line one-var -- User insertion follows the separate admin fixture insert.
    const user = await database.db
      .insert(appUsers)
      .values({ username: userUsername, passwordHash: userHash })
      .returning({ id: appUsers.id })
      .then(([created]) => created);
    if (!user) {
      throw new Error("Expected isolated command test user");
    }
    userId = user.id;
    await database.db.insert(nodePermissions).values({ userId, nodeId, permission: "write" });
    // oxlint-disable-next-line one-var -- Login follows fixture creation and permission assignment.
    const [adminLogin, userLogin] = await Promise.all([
      auth.login(adminUsername, adminPassword, "127.0.0.21"),
      auth.login(userUsername, userPassword, "127.0.0.22"),
    ]);
    if (adminLogin.kind !== "success" || userLogin.kind !== "success") {
      throw new Error("Could not create isolated command API sessions");
    }
    adminToken = adminLogin.token;
    userToken = userLogin.token;
    server = app.listen(0);
    await Promise.all([waitForConnect(mockNode), subscribeMockNode()]);
    await Bun.sleep(250);
  }, 20_000);

  afterAll(async () => {
    server?.stop(true);
    mockNode.end(true);
    await commandClient.stop();
    await database.db.delete(commands).where(eq(commands.nodeId, nodeName));
    await database.db.delete(nodePermissions).where(eq(nodePermissions.userId, userId));
    await database.db.delete(userSessions).where(eq(userSessions.userId, userId));
    await database.db.delete(appUsers).where(eq(appUsers.id, userId));
    await database.db.delete(adminUsers).where(eq(adminUsers.username, adminUsername));
    await database.client.end();
  });

  test("admin and node write grant can ping; the command is persisted and acknowledged", async () => {
    const port = server?.server?.port;
    if (port === undefined) {
      throw new Error("Expected isolated REST server");
    }
    // oxlint-disable-next-line one-var -- HTTP calls are sequenced so each returned command can be verified.
    const adminResponse = await fetch(`http://127.0.0.1:${port}/api/nodes/${nodeName}/commands`, {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "ping" }),
    });
    expect(adminResponse.status).toBe(202);
    // oxlint-disable-next-line one-var -- Decode follows the HTTP status assertion.
    const adminBody = (await adminResponse.json()) as {
      command: { command_id: string; type: string };
    };
    expect(adminBody.command.type).toBe("ping");
    // oxlint-disable-next-line one-var -- Poll only after extracting the returned ID.
    const adminCommand = await waitForCommand(port, adminBody.command.command_id, adminToken);
    expect(adminCommand.result).toBe("pong");

    // oxlint-disable-next-line one-var -- Keep the write-user request after the admin command assertion.
    const writeResponse = await fetch(`http://127.0.0.1:${port}/api/nodes/${nodeName}/commands`, {
      method: "POST",
      headers: { authorization: `Bearer ${userToken}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "ping" }),
    });
    expect(writeResponse.status).toBe(202);
    // oxlint-disable-next-line one-var -- Decode and poll are a sequential response-processing step.
    const writeBody = (await writeResponse.json()) as { command: { command_id: string } },
      writeCommand = await waitForCommand(port, writeBody.command.command_id, userToken);
    expect(writeCommand.result).toBe("pong");
  });
});
