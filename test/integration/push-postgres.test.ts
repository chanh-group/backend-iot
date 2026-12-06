import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  alerts,
  appUsers,
  nodes,
  pushDeviceRegistrations,
  pushTasks,
  userSessions,
} from "../../src/infrastructure/db/schema.ts";
import { requireDataTestDatabase } from "./require-isolated-config.ts";

const database = createDbClient(requireDataTestDatabase()),
  ids = {
    node: `push-${crypto.randomUUID()}`,
    userName: `push-${crypto.randomUUID()}`,
    alert: crypto.randomUUID(),
  };
let userId: string | undefined,
  sessionId: string | undefined,
  registrationId: string | undefined,
  taskId: string | undefined;

afterAll(async () => {
  if (taskId) {
    await database.db.delete(pushTasks).where(eq(pushTasks.id, taskId));
  }
  if (registrationId) {
    await database.db
      .delete(pushDeviceRegistrations)
      .where(eq(pushDeviceRegistrations.id, registrationId));
  }
  if (sessionId) {
    await database.db.delete(userSessions).where(eq(userSessions.id, sessionId));
  }
  if (userId) {
    await database.db.delete(appUsers).where(eq(appUsers.id, userId));
  }
  await database.db.delete(alerts).where(eq(alerts.id, ids.alert));
  await database.db.delete(nodes).where(eq(nodes.nodeId, ids.node));
  await database.client.end();
});

describe("push PostgreSQL foundation", () => {
  test("persists a session-bound encrypted token and unique alert transition task", async () => {
    await database.db.insert(nodes).values({ nodeId: ids.node });
    const [user] = await database.db
      .insert(appUsers)
      .values({ username: ids.userName, passwordHash: "integration-test-hash" })
      .returning({ id: appUsers.id });
    if (!user) {
      throw new Error("Expected inserted push integration user");
    }
    userId = user.id;

    // oxlint-disable-next-line one-var -- Session creation depends on the inserted user ID.
    const [session] = await database.db
      .insert(userSessions)
      .values({ userId, tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60_000) })
      .returning({ id: userSessions.id });
    if (!session) {
      throw new Error("Expected inserted push integration session");
    }
    sessionId = session.id;

    await database.db.insert(alerts).values({
      id: ids.alert,
      nodeId: ids.node,
      type: "humidity_high",
      value: 81,
      status: "open",
    });
    // oxlint-disable-next-line one-var -- Registration creation depends on the inserted session ID.
    const [registration] = await database.db
      .insert(pushDeviceRegistrations)
      .values({
        deviceId: "integration-device",
        tokenCiphertext: "encrypted-test-token",
        userSessionId: sessionId,
      })
      .returning({ id: pushDeviceRegistrations.id });
    if (!registration) {
      throw new Error("Expected inserted push registration");
    }
    registrationId = registration.id;

    // oxlint-disable-next-line one-var -- Task creation depends on the inserted alert and transition.
    const [task] = await database.db
      .insert(pushTasks)
      .values({ alertId: ids.alert, transition: "opened" })
      .returning({ id: pushTasks.id, status: pushTasks.status });
    if (!task) {
      throw new Error("Expected inserted durable push task");
    }
    taskId = task.id;
    expect(task.status).toBe("pending");

    // oxlint-disable-next-line one-var -- Keep execution separate from the rejection assertion.
    const duplicateTask = database.db
      .insert(pushTasks)
      .values({ alertId: ids.alert, transition: "opened" })
      .execute();
    await expect(duplicateTask).rejects.toThrow();
  });
});
