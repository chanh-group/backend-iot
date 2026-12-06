import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  alerts,
  appUsers,
  nodePermissions,
  nodes,
  pushDeviceRegistrations,
  pushTasks,
  userSessions,
} from "../../src/infrastructure/db/schema.ts";
import { PushTaskMaxAgeMs } from "../../src/modules/push/repository.ts";
import { PgPushWorkerRepository } from "../../src/modules/push/worker-pg.ts";
import { PushWorker } from "../../src/modules/push/worker.ts";
import { requireDataTestDatabase } from "./require-isolated-config.ts";

const database = createDbClient(requireDataTestDatabase()),
  ids = {
    node: `push-${crypto.randomUUID()}`,
    allowedUser: `push-allowed-${crypto.randomUUID()}`,
    deniedUser: `push-denied-${crypto.randomUUID()}`,
    alert: crypto.randomUUID(),
  },
  expired = {
    node: `push-expired-${crypto.randomUUID()}`,
    alert: crypto.randomUUID(),
  },
  race = {
    node: `push-race-${crypto.randomUUID()}`,
    username: `push-race-user-${crypto.randomUUID()}`,
    alert: crypto.randomUUID(),
    userId: "",
    sessionId: "",
    registrationId: "",
  },
  sessionIds: string[] = [],
  userIds: string[] = [],
  registrationIds: string[] = [],
  taskIds: string[] = [];

afterAll(async () => {
  try {
    if (taskIds.length) {
      await database.db.delete(pushTasks).where(eq(pushTasks.alertId, ids.alert));
    }
    await database.db.delete(pushTasks).where(eq(pushTasks.alertId, race.alert));
    await database.db.delete(pushTasks).where(eq(pushTasks.alertId, expired.alert));
    if (race.registrationId) {
      await database.db
        .delete(pushDeviceRegistrations)
        .where(eq(pushDeviceRegistrations.id, race.registrationId));
    }
    if (race.sessionId) {
      await database.db.delete(userSessions).where(eq(userSessions.id, race.sessionId));
    }
    if (race.userId) {
      await database.db.delete(nodePermissions).where(eq(nodePermissions.nodeId, race.node));
      await database.db.delete(appUsers).where(eq(appUsers.id, race.userId));
    }
    await database.db.delete(alerts).where(eq(alerts.id, race.alert));
    await database.db.delete(nodes).where(eq(nodes.nodeId, race.node));
    await database.db.delete(alerts).where(eq(alerts.id, expired.alert));
    await database.db.delete(nodes).where(eq(nodes.nodeId, expired.node));
    if (registrationIds.length) {
      await database.db
        .delete(pushDeviceRegistrations)
        .where(eq(pushDeviceRegistrations.userSessionId, sessionIds[0] ?? ""));
      await database.db
        .delete(pushDeviceRegistrations)
        .where(eq(pushDeviceRegistrations.userSessionId, sessionIds[1] ?? ""));
    }
    if (sessionIds.length) {
      await database.db.delete(userSessions).where(eq(userSessions.id, sessionIds[0] ?? ""));
      await database.db.delete(userSessions).where(eq(userSessions.id, sessionIds[1] ?? ""));
    }
    if (userIds.length) {
      await database.db.delete(nodePermissions).where(eq(nodePermissions.nodeId, ids.node));
      await database.db.delete(appUsers).where(eq(appUsers.id, userIds[0] ?? ""));
      await database.db.delete(appUsers).where(eq(appUsers.id, userIds[1] ?? ""));
    }
    await database.db.delete(alerts).where(eq(alerts.id, ids.alert));
    await database.db.delete(nodes).where(eq(nodes.nodeId, ids.node));
  } finally {
    await database.client.end();
  }
});

describe.serial("push PostgreSQL worker", () => {
  test("dispatches only to permitted sessions, retries durably across restart, and removes invalid tokens", async () => {
    await database.db.insert(nodes).values({ nodeId: ids.node });
    const users = await database.db
      .insert(appUsers)
      .values([
        { username: ids.allowedUser, passwordHash: "integration-test-hash" },
        { username: ids.deniedUser, passwordHash: "integration-test-hash" },
      ])
      .returning({ id: appUsers.id });
    expect(users).toHaveLength(2);
    userIds.push(...users.map(({ id }) => id));

    await database.db.insert(nodePermissions).values({
      userId: users[0]!.id,
      nodeId: ids.node,
      permission: "read",
    });
    // oxlint-disable-next-line one-var -- Session creation depends on the inserted users.
    const sessions = await database.db
      .insert(userSessions)
      .values([
        {
          userId: users[0]!.id,
          tokenHash: crypto.randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        },
        {
          userId: users[1]!.id,
          tokenHash: crypto.randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      ])
      .returning({ id: userSessions.id });
    expect(sessions).toHaveLength(2);
    sessionIds.push(...sessions.map(({ id }) => id));

    await database.db.insert(alerts).values({
      id: ids.alert,
      nodeId: ids.node,
      type: "humidity_high",
      value: 81,
      status: "open",
    });
    // oxlint-disable-next-line one-var -- Registrations depend on the inserted sessions.
    const registrations = await database.db
      .insert(pushDeviceRegistrations)
      .values([
        {
          deviceId: "permitted-device",
          tokenCiphertext: "retry-token",
          userSessionId: sessions[0]!.id,
        },
        {
          deviceId: "invalid-token-device",
          tokenCiphertext: "invalid-token",
          userSessionId: sessions[0]!.id,
        },
        {
          deviceId: "no-permission-device",
          tokenCiphertext: "denied-token",
          userSessionId: sessions[1]!.id,
        },
      ])
      .returning({ id: pushDeviceRegistrations.id });
    expect(registrations).toHaveLength(3);
    registrationIds.push(...registrations.map(({ id }) => id));

    // oxlint-disable-next-line one-var -- Task creation depends on the inserted alert.
    const [task] = await database.db
      .insert(pushTasks)
      .values({
        alertId: ids.alert,
        transition: "opened",
        createdAt: new Date(Date.now() - 30 * 60 * 1_000),
      })
      .returning({
        id: pushTasks.id,
        status: pushTasks.status,
        nextAttemptAt: pushTasks.nextAttemptAt,
        createdAt: pushTasks.createdAt,
      });
    if (!task) {
      throw new Error("Expected inserted durable push task");
    }
    taskIds.push(task.id);
    expect(task.status).toBe("pending");

    // oxlint-disable-next-line one-var -- Keep duplicate enqueue execution separate from its assertion.
    const duplicateTask = database.db
      .insert(pushTasks)
      .values({ alertId: ids.alert, transition: "opened" })
      .execute();
    await expect(duplicateTask).rejects.toThrow();

    // oxlint-disable-next-line one-var -- Capture sent tokens and task timestamps independently from retry state.
    const sentTokens: string[] = [],
      sentTaskTimes: { createdAt: Date; sentAt: number }[] = [];
    let permittedAttempts = 0;
    // oxlint-disable-next-line one-var -- Worker factory needs the mutable fake sender state above.
    const makeWorker = () =>
      new PushWorker({
        repository: new PgPushWorkerRepository(database.db),
        cipher: { decrypt: async (ciphertext) => ciphertext },
        sender: {
          send: async ({ token, taskCreatedAt }) => {
            sentTokens.push(token);
            sentTaskTimes.push({ createdAt: taskCreatedAt, sentAt: Date.now() });
            if (token === "invalid-token") {
              return { outcome: "permanent_failure", reason: "invalid_token" };
            }
            if (token === "retry-token" && permittedAttempts++ === 0) {
              return { outcome: "retry", retryAfterMs: 0 };
            }
            return { outcome: "accepted" };
          },
        },
        reporter: {
          databaseUnavailable: () => {},
          taskFailed: () => {},
          tokenDecryptionFailure: () => {},
        },
      });

    // oxlint-disable-next-line one-var -- Use a fixed time for deterministic retry assertions.
    const firstRunAt = new Date(task.nextAttemptAt.getTime() + 1_000);
    expect(await makeWorker().processNext(firstRunAt)).toMatchObject({
      kind: "processed",
      taskId: task.id,
      status: "retry",
    });
    // oxlint-disable-next-line one-var -- Read persisted task state after processing.
    const [retriedTask] = await database.db
      .select()
      .from(pushTasks)
      .where(eq(pushTasks.id, task.id));
    expect(retriedTask?.status).toBe("pending");
    expect(retriedTask?.attempts).toBe(1);
    expect(retriedTask?.lastErrorCode).toBe("fcm_retry");
    expect(retriedTask?.nextAttemptAt.getTime()).toBe(firstRunAt.getTime() + 1_000);
    expect(sentTokens.toSorted()).toEqual(["invalid-token", "retry-token"]);
    expect(sentTaskTimes).toHaveLength(2);
    for (const { createdAt, sentAt } of sentTaskTimes) {
      expect(createdAt).toEqual(task.createdAt);
      expect(sentAt - createdAt.getTime()).toBeGreaterThanOrEqual(30 * 60 * 1_000);
      expect(sentAt - createdAt.getTime()).toBeLessThan(PushTaskMaxAgeMs);
    }

    // oxlint-disable-next-line one-var -- Verify invalid token registration removal in PostgreSQL.
    const remainingRegistrations = await database.db
      .select({ id: pushDeviceRegistrations.id })
      .from(pushDeviceRegistrations)
      .where(eq(pushDeviceRegistrations.userSessionId, sessions[0]!.id));
    expect(remainingRegistrations).toHaveLength(1);
    expect(remainingRegistrations[0]?.id).toBe(registrations[0]?.id);

    // A new worker/repository instance simulates process restart; the pending task remains in PostgreSQL.
    expect(await makeWorker().processNext(new Date(firstRunAt.getTime() + 2_000))).toMatchObject({
      kind: "processed",
      taskId: task.id,
      status: "accepted",
    });
    // oxlint-disable-next-line one-var -- Verify durable task state after creating a fresh worker.
    const [acceptedTask] = await database.db
      .select()
      .from(pushTasks)
      .where(eq(pushTasks.id, task.id));
    expect(acceptedTask?.status).toBe("accepted");
    expect(acceptedTask?.attempts).toBe(2);
    expect(acceptedTask?.acceptedAt).toBeInstanceOf(Date);
    expect(sentTokens.toSorted()).toEqual(["invalid-token", "retry-token", "retry-token"]);
    expect(sentTokens).not.toContain("denied-token");
  });

  test("persists sender expiration when ADC makes the task exceed one hour", async () => {
    const createdAt = new Date(Date.now() - PushTaskMaxAgeMs + 5_000),
      [task] = await database.db
        .insert(pushTasks)
        .values({
          alertId: ids.alert,
          transition: "acknowledged",
          createdAt,
        })
        .returning({ id: pushTasks.id });
    if (!task) {
      throw new Error("Expected inserted near-expiry push task");
    }

    // oxlint-disable-next-line one-var -- Worker processes the persisted near-expiry task fixture.
    const worker = new PushWorker({
      repository: new PgPushWorkerRepository(database.db),
      cipher: { decrypt: async (ciphertext) => ciphertext },
      sender: {
        send: async ({ taskCreatedAt }) => {
          expect(taskCreatedAt).toEqual(createdAt);
          return { outcome: "expired" };
        },
      },
      reporter: {
        databaseUnavailable: () => {},
        taskFailed: () => {},
        tokenDecryptionFailure: () => {},
      },
    });

    expect(await worker.processNext(new Date(createdAt.getTime() + PushTaskMaxAgeMs))).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "failed",
      errorCode: "task_expired",
    });
    // oxlint-disable-next-line one-var -- Verify durable state after sender expiration.
    const [failedTask] = await database.db
      .select({
        status: pushTasks.status,
        attempts: pushTasks.attempts,
        lastErrorCode: pushTasks.lastErrorCode,
      })
      .from(pushTasks)
      .where(eq(pushTasks.id, task.id));
    expect(failedTask).toEqual({ status: "failed", attempts: 1, lastErrorCode: "task_expired" });
  });

  test("permanently skips tasks older than one hour using their persisted creation time", async () => {
    await database.db.insert(nodes).values({ nodeId: expired.node });
    await database.db.insert(alerts).values({
      id: expired.alert,
      nodeId: expired.node,
      type: "humidity_high",
      value: 81,
      status: "open",
    });
    const [task] = await database.db
      .insert(pushTasks)
      .values({
        alertId: expired.alert,
        transition: "opened",
        createdAt: new Date(Date.now() - PushTaskMaxAgeMs - 1_000),
      })
      .returning({ id: pushTasks.id });
    if (!task) {
      throw new Error("Expected inserted expired push task");
    }

    let dispatched = false;
    expect(
      await new PgPushWorkerRepository(database.db).processNext(
        async () => {
          dispatched = true;
          return { kind: "accepted", removeRegistrations: [] };
        },
        new Date(Date.now() + 1_000),
      ),
    ).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "failed",
      errorCode: "task_expired",
    });
    expect(dispatched).toBe(false);
    // oxlint-disable-next-line one-var -- Read persisted task state after expiration handling.
    const [failedTask] = await database.db
      .select({ status: pushTasks.status, lastErrorCode: pushTasks.lastErrorCode })
      .from(pushTasks)
      .where(eq(pushTasks.id, task.id));
    expect(failedTask).toEqual({ status: "failed", lastErrorCode: "task_expired" });
  });

  test("keeps an updated ciphertext when invalidating the selected token and uses it next time", async () => {
    await database.db.insert(nodes).values({ nodeId: race.node });
    // oxlint-disable-next-line one-var -- Independent test fixtures are inserted sequentially.
    const [user] = await database.db
      .insert(appUsers)
      .values({ username: race.username, passwordHash: "integration-test-hash" })
      .returning({ id: appUsers.id });
    if (!user) {
      throw new Error("Expected inserted race-test user");
    }
    race.userId = user.id;
    await database.db.insert(nodePermissions).values({
      userId: user.id,
      nodeId: race.node,
      permission: "read",
    });
    // oxlint-disable-next-line one-var -- Session creation depends on the inserted race-test user.
    const [session] = await database.db
      .insert(userSessions)
      .values({
        userId: user.id,
        tokenHash: crypto.randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning({ id: userSessions.id });
    if (!session) {
      throw new Error("Expected inserted race-test session");
    }
    race.sessionId = session.id;
    await database.db.insert(alerts).values({
      id: race.alert,
      nodeId: race.node,
      type: "humidity_high",
      value: 81,
      status: "open",
    });
    // oxlint-disable-next-line one-var -- Registration depends on the newly inserted session.
    const [registration] = await database.db
      .insert(pushDeviceRegistrations)
      .values({
        deviceId: "race-device",
        tokenCiphertext: "old-ciphertext",
        userSessionId: session.id,
      })
      .returning({ id: pushDeviceRegistrations.id });
    if (!registration) {
      throw new Error("Expected inserted race-test registration");
    }
    race.registrationId = registration.id;
    // oxlint-disable-next-line one-var -- The first task's DB timestamp controls its eligibility.
    const [firstTask] = await database.db
      .insert(pushTasks)
      .values({ alertId: race.alert, transition: "opened" })
      .returning({ id: pushTasks.id, nextAttemptAt: pushTasks.nextAttemptAt });
    if (!firstTask) {
      throw new Error("Expected inserted race-test task");
    }

    // oxlint-disable-next-line one-var -- The sender fixture is captured by the worker callback.
    const sentTokens: string[] = [],
      worker = new PushWorker({
        repository: new PgPushWorkerRepository(database.db),
        cipher: { decrypt: async (ciphertext) => ciphertext },
        sender: {
          send: async ({ token }) => {
            sentTokens.push(token);
            if (token === "old-ciphertext") {
              await database.db
                .update(pushDeviceRegistrations)
                .set({ tokenCiphertext: "refreshed-ciphertext", updatedAt: new Date() })
                .where(eq(pushDeviceRegistrations.id, registration.id));
              return { outcome: "permanent_failure", reason: "invalid_token" };
            }
            return { outcome: "accepted" };
          },
        },
        reporter: {
          databaseUnavailable: () => {},
          taskFailed: () => {},
          tokenDecryptionFailure: () => {},
        },
      });

    expect(
      await worker.processNext(new Date(firstTask.nextAttemptAt.getTime() + 1_000)),
    ).toMatchObject({
      kind: "processed",
      taskId: firstTask.id,
      status: "accepted",
    });
    // oxlint-disable-next-line one-var -- Verify the new value after the conditional delete committed.
    const [afterInvalidation] = await database.db
      .select({ tokenCiphertext: pushDeviceRegistrations.tokenCiphertext })
      .from(pushDeviceRegistrations)
      .where(eq(pushDeviceRegistrations.id, registration.id));
    expect(afterInvalidation?.tokenCiphertext).toBe("refreshed-ciphertext");

    // The refreshed ciphertext is used by the next transition, not retroactively in the in-flight send.
    // oxlint-disable-next-line one-var -- The second transition verifies subsequent registration use.
    const [secondTask] = await database.db
      .insert(pushTasks)
      .values({ alertId: race.alert, transition: "acknowledged" })
      .returning({ id: pushTasks.id, nextAttemptAt: pushTasks.nextAttemptAt });
    if (!secondTask) {
      throw new Error("Expected inserted second race-test task");
    }
    expect(
      await worker.processNext(new Date(secondTask.nextAttemptAt.getTime() + 1_000)),
    ).toMatchObject({
      kind: "processed",
      taskId: secondTask.id,
      status: "accepted",
    });
    expect(sentTokens).toEqual(["old-ciphertext", "refreshed-ciphertext"]);
  });
});
