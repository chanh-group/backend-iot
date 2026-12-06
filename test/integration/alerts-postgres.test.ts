import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  adminUsers,
  alertEvents,
  alerts,
  appUsers,
  nodePermissions,
  nodes,
  pushTasks,
} from "../../src/infrastructure/db/schema.ts";
import { PgAccessRepository } from "../../src/modules/access/pg.ts";
import { PgAlertsRepository } from "../../src/modules/alerts/pg.ts";
import { requireDataTestDatabase } from "./require-isolated-config.ts";

const databaseUrl = requireDataTestDatabase();

describe("alerts repository PostgreSQL", () => {
  const database = createDbClient(databaseUrl),
    repository = new PgAlertsRepository(database.db),
    accessRepository = new PgAccessRepository(database.db),
    nodeId = `alerts-repository-${crypto.randomUUID()}`,
    adminUsername = `alerts-repository-${crypto.randomUUID()}`,
    alertIds: [string, string, string, string, string, string, string] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ],
    start = new Date("2026-04-05T06:07:08.000Z");
  let adminId: string;
  // oxlint-disable-next-line one-var -- The test identity is initialized after the async admin insert.
  const adminActor = () => ({ id: adminId, role: "admin" as const }),
    waitFor = async (condition: () => Promise<boolean>, description: string) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- Each poll must observe the latest database lock state.
        if (await condition()) {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- Back off briefly between PostgreSQL state polls.
        await Bun.sleep(10);
      }
      throw new Error(`Timed out waiting for PostgreSQL barrier: ${description}`);
    },
    raceAckAgainst = async (mutation: "revoke" | "downgrade" | "disable") => {
      const raceNodeId = `alerts-race-${crypto.randomUUID()}`,
        username = `alerts-race-${crypto.randomUUID()}`,
        firstAlertId = crypto.randomUUID(),
        secondAlertId = crypto.randomUUID(),
        user = await database.db
          .insert(appUsers)
          .values({ username, passwordHash: "integration-test-hash" })
          .returning({ id: appUsers.id })
          .then(([created]) => created),
        barrierId = Math.floor(Math.random() * 2_000_000_000) + 1,
        suffix = crypto.randomUUID().replaceAll("-", ""),
        functionName = `test_ack_barrier_${suffix}`,
        triggerName = `test_ack_barrier_${suffix}`;
      if (!user) {
        throw new Error("Expected inserted race-test user");
      }
      await database.db.insert(nodes).values({ nodeId: raceNodeId });
      await database.db.insert(nodePermissions).values({
        userId: user.id,
        nodeId: raceNodeId,
        permission: "write",
      });
      await database.db.insert(alerts).values([
        {
          id: firstAlertId,
          nodeId: raceNodeId,
          type: "humidity_high",
          value: 81,
          status: "open",
        },
        {
          id: secondAlertId,
          nodeId: raceNodeId,
          type: "gas_high",
          value: 1501,
          status: "open",
        },
      ]);
      await database.db.execute(
        sql.raw(`CREATE FUNCTION "${functionName}"() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            PERFORM pg_advisory_xact_lock(${barrierId}::bigint);
            RETURN NEW;
          END
        $$`),
      );
      await database.db.execute(
        sql.raw(`CREATE TRIGGER "${triggerName}" BEFORE UPDATE ON alerts
          FOR EACH ROW WHEN (OLD.id = '${firstAlertId}'::uuid)
          EXECUTE FUNCTION "${functionName}"()`),
      );

      let releaseAckBarrier!: () => void,
        signalHolderReady!: () => void,
        ackPromise: ReturnType<typeof repository.acknowledge> | undefined,
        mutationPromise: Promise<unknown> | undefined;
      // oxlint-disable-next-line one-var -- The test transaction must exist before starting the blocked ACK.
      const ackBarrier = new Promise<void>((resolve) => {
          releaseAckBarrier = resolve;
        }),
        holderReady = new Promise<void>((resolve) => {
          signalHolderReady = resolve;
        }),
        holderPromise = database.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(${BigInt(barrierId)})`);
          signalHolderReady();
          await ackBarrier;
        });
      await holderReady;

      try {
        ackPromise = repository.acknowledge(firstAlertId, { id: user.id, role: "user" });
        await waitFor(async () => {
          const [state] = await database.client.unsafe<{ waiting: boolean }[]>(
            `SELECT EXISTS (
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory' AND classid = 0::oid
                AND objid = $1::oid AND objsubid = 1 AND NOT granted
            ) AS waiting`,
            [barrierId],
          );
          return state?.waiting ?? false;
        }, "ACK to reach its trigger after locking the user grant");

        let mutationWait = "FALSE";
        switch (mutation) {
          case "revoke":
            mutationWait =
              "position('delete' in lower(query)) > 0 AND position('node_permissions' in lower(query)) > 0";
            mutationPromise = accessRepository.revokeNodePermission({
              userId: user.id,
              nodeId: raceNodeId,
            });
            break;
          case "downgrade":
            mutationWait =
              "position('insert' in lower(query)) > 0 AND position('node_permissions' in lower(query)) > 0";
            mutationPromise = accessRepository.grantNodePermission({
              userId: user.id,
              nodeId: raceNodeId,
              permission: "read",
            });
            break;
          case "disable":
            mutationWait =
              "position('for update' in lower(query)) > 0 AND position('app_users' in lower(query)) > 0";
            mutationPromise = accessRepository.disableUser(user.id);
            break;
        }
        await waitFor(async () => {
          const [state] = await database.client.unsafe<{ waiting: boolean }[]>(
            `SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND ${mutationWait}
            ) AS waiting`,
          );
          return state?.waiting ?? false;
        }, `${mutation} to block behind the in-flight ACK transaction`);

        releaseAckBarrier();
        // oxlint-disable-next-line one-var -- Await ACK before inspecting the competing permission mutation.
        const acknowledged = await ackPromise,
          changed = await mutationPromise;
        await holderPromise;
        expect(acknowledged).toMatchObject({
          alert: { status: "ack", acknowledgedByUserId: user.id },
          changed: true,
        });
        // oxlint-disable-next-line one-var -- Translate the mutation kind only after both operations settle.
        const expectedMutation = {
          revoke: "revoked",
          downgrade: "granted",
          disable: "disabled",
        }[mutation];
        expect(changed).toMatchObject({ kind: expectedMutation });
        expect(
          await repository.acknowledge(secondAlertId, { id: user.id, role: "user" }),
        ).toBeNull();
      } finally {
        releaseAckBarrier();
        await Promise.allSettled([
          holderPromise,
          ...(ackPromise ? [ackPromise] : []),
          ...(mutationPromise ? [mutationPromise] : []),
        ]);
        await database.db.execute(sql.raw(`DROP TRIGGER IF EXISTS "${triggerName}" ON alerts`));
        await database.db.execute(sql.raw(`DROP FUNCTION IF EXISTS "${functionName}"()`));
        await database.db
          .delete(pushTasks)
          .where(inArray(pushTasks.alertId, [firstAlertId, secondAlertId]));
        await database.db.delete(alertEvents).where(eq(alertEvents.nodeId, raceNodeId));
        await database.db.delete(alerts).where(eq(alerts.nodeId, raceNodeId));
        await database.db.delete(nodePermissions).where(eq(nodePermissions.userId, user.id));
        await database.db.delete(appUsers).where(eq(appUsers.id, user.id));
        await database.db.delete(nodes).where(eq(nodes.nodeId, raceNodeId));
      }
    };

  beforeAll(async () => {
    const [admin] = await database.db
      .insert(adminUsers)
      .values({ username: adminUsername, passwordHash: "integration-test-hash" })
      .returning({ id: adminUsers.id });
    if (!admin) {
      throw new Error("Expected inserted integration admin");
    }
    adminId = admin.id;
    await database.db.insert(nodes).values({ nodeId });
    await database.db.insert(alerts).values([
      {
        id: alertIds[0],
        nodeId,
        type: "humidity_high",
        value: 81,
        status: "open",
        createdAt: start,
      },
      {
        id: alertIds[1],
        nodeId,
        type: "gas_high",
        value: 1501,
        status: "ack",
        createdAt: new Date(start.getTime() + 1_000),
        acknowledgedAt: start,
        acknowledgedBy: adminId,
      },
      {
        id: alertIds[2],
        nodeId,
        type: "temperature_high",
        value: 46,
        status: "resolved",
        createdAt: new Date(start.getTime() + 2_000),
        resolvedAt: new Date(start.getTime() + 3_000),
      },
      {
        id: alertIds[3],
        nodeId,
        type: "sensor_error",
        value: 82,
        status: "open",
        createdAt: new Date(start.getTime() + 4_000),
      },
      {
        id: alertIds[4],
        nodeId,
        type: "offline",
        value: 1,
        status: "open",
        createdAt: new Date(start.getTime() + 5_000),
      },
      {
        id: alertIds[5],
        nodeId,
        type: "sensor_error",
        value: 1,
        status: "resolved",
        createdAt: sql`'2026-04-05T06:07:18.000100Z'::timestamptz`,
      },
      {
        id: alertIds[6],
        nodeId,
        type: "offline",
        value: 1,
        status: "resolved",
        createdAt: sql`'2026-04-05T06:07:18.000200Z'::timestamptz`,
      },
    ]);
  });

  afterAll(async () => {
    await database.db.delete(pushTasks).where(inArray(pushTasks.alertId, alertIds));
    await database.db.delete(alertEvents).where(eq(alertEvents.nodeId, nodeId));
    await database.db.delete(nodePermissions).where(eq(nodePermissions.nodeId, nodeId));
    await database.db.delete(alerts).where(eq(alerts.nodeId, nodeId));
    await database.db.delete(nodes).where(eq(nodes.nodeId, nodeId));
    if (adminId) {
      await database.db.delete(adminUsers).where(eq(adminUsers.id, adminId));
    }
    await database.client.end();
  });

  test("lists newest first with optional filters, half-open bounds, keyset cursor, and exact limit", async () => {
    const all = await repository.list({ nodeId, limit: 2 });
    expect(all).toHaveLength(2);
    expect(all.map((alert) => alert.id)).toEqual([alertIds[6], alertIds[5]]);

    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const [first] = await repository.list({ nodeId, limit: 1 });
    if (!first) {
      throw new Error("Expected first alert page row");
    }
    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const next = await repository.list({
      nodeId,
      limit: 10,
      cursor: { createdAt: first.cursorCreatedAt, id: first.id },
    });
    expect(next.map((alert) => alert.id)).toEqual([
      alertIds[5],
      alertIds[4],
      alertIds[3],
      alertIds[2],
      alertIds[1],
      alertIds[0],
    ]);

    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const bounded = await repository.list({
      nodeId,
      from: new Date(start.getTime() + 1_000),
      to: new Date(start.getTime() + 2_000),
      limit: 10,
    });
    expect(bounded.map((alert) => alert.id)).toEqual([alertIds[1]]);
    expect(await repository.list({ nodeId, status: "ack", limit: 10 })).toHaveLength(1);
  });

  test("filters user pages in SQL and permits ACK only with write on the alert node", async () => {
    const allowedNodeId = `alerts-allowed-${crypto.randomUUID()}`,
      deniedNodeId = `alerts-denied-${crypto.randomUUID()}`,
      username = `alerts-user-${crypto.randomUUID()}`,
      allowedAlertId = crypto.randomUUID(),
      deniedAlertId = crypto.randomUUID(),
      userCreatedAt = new Date();
    let userId: string | undefined;
    await database.db.insert(nodes).values([{ nodeId: allowedNodeId }, { nodeId: deniedNodeId }]);
    try {
      const [user] = await database.db
        .insert(appUsers)
        .values({ username, passwordHash: "integration-test-hash" })
        .returning({ id: appUsers.id });
      if (!user) {
        throw new Error("Expected inserted alert integration user");
      }
      userId = user.id;
      await database.db.insert(nodePermissions).values({
        userId,
        nodeId: allowedNodeId,
        permission: "read",
      });
      await database.db.insert(alerts).values([
        {
          id: allowedAlertId,
          nodeId: allowedNodeId,
          type: "humidity_high",
          value: 81,
          status: "open",
          createdAt: userCreatedAt,
        },
        {
          id: deniedAlertId,
          nodeId: deniedNodeId,
          type: "gas_high",
          value: 1501,
          status: "open",
          createdAt: new Date(userCreatedAt.getTime() + 1_000),
        },
      ]);

      // oxlint-disable-next-line one-var -- Query assertions follow integration fixture writes.
      const page = await repository.list({ userId, limit: 1 });
      expect(page.map((alert) => alert.id)).toEqual([allowedAlertId]);
      expect(await repository.list({ userId, nodeId: deniedNodeId, limit: 1 })).toEqual([]);
      expect(await repository.acknowledge(allowedAlertId, { id: userId, role: "user" })).toBeNull();
      expect(await repository.acknowledge(deniedAlertId, { id: userId, role: "user" })).toBeNull();

      await database.db
        .update(nodePermissions)
        .set({ permission: "write" })
        .where(and(eq(nodePermissions.userId, userId), eq(nodePermissions.nodeId, allowedNodeId)));
      // oxlint-disable-next-line one-var -- The ACK assertion follows the permission upgrade.
      const acknowledged = await repository.acknowledge(allowedAlertId, {
        id: userId,
        role: "user",
      });
      expect(acknowledged).toMatchObject({
        alert: {
          status: "ack",
          acknowledgedBy: null,
          acknowledgedByUserId: userId,
        },
        changed: true,
      });
      expect(await repository.acknowledge(deniedAlertId, { id: userId, role: "user" })).toBeNull();
    } finally {
      await database.db
        .delete(pushTasks)
        .where(inArray(pushTasks.alertId, [allowedAlertId, deniedAlertId]));
      await database.db
        .delete(alertEvents)
        .where(inArray(alertEvents.nodeId, [allowedNodeId, deniedNodeId]));
      await database.db.delete(alerts).where(inArray(alerts.nodeId, [allowedNodeId, deniedNodeId]));
      await database.db
        .delete(nodePermissions)
        .where(inArray(nodePermissions.nodeId, [allowedNodeId, deniedNodeId]));
      if (userId) {
        await database.db.delete(appUsers).where(eq(appUsers.id, userId));
      }
      await database.db.delete(nodes).where(inArray(nodes.nodeId, [allowedNodeId, deniedNodeId]));
    }
  });

  test("serializes ACK against concurrent revoke, downgrade, and disable", async () => {
    await raceAckAgainst("revoke");
    await raceAckAgainst("downgrade");
    await raceAckAgainst("disable");
  });

  test("preserves PostgreSQL microseconds across adjacent cursor pages", async () => {
    // oxlint-disable-next-line one-var -- Separate declarations preserve the list/continue test phases.
    const [first] = await repository.list({ nodeId, status: "resolved", limit: 1 });
    if (!first) {
      throw new Error("Expected first microsecond alert row");
    }
    expect(first.id).toBe(alertIds[6]);
    expect(first.createdAt.toISOString()).toBe("2026-04-05T06:07:18.000Z");
    expect(first.cursorCreatedAt).toBe("2026-04-05T06:07:18.000200Z");

    // oxlint-disable-next-line one-var -- The next page uses the exact timestamp selected from PostgreSQL.
    const next = await repository.list({
      nodeId,
      status: "resolved",
      limit: 10,
      cursor: { createdAt: first.cursorCreatedAt, id: first.id },
    });
    expect(next[0]?.id).toBe(alertIds[5]);
    expect(next[0]?.cursorCreatedAt).toBe("2026-04-05T06:07:18.000100Z");
  });

  test("acknowledges open once, preserves ack and resolved rows, and returns null when missing", async () => {
    const acknowledged = await repository.acknowledge(alertIds[0]!, adminActor());
    expect(acknowledged?.alert.status).toBe("ack");
    expect(acknowledged?.alert.acknowledgedBy).toBe(adminId);
    expect(acknowledged?.alert.acknowledgedAt).toBeInstanceOf(Date);
    expect(acknowledged?.changed).toBe(true);

    // oxlint-disable-next-line one-var -- Separate declarations preserve the first/retry ACK assertions.
    const repeated = await repository.acknowledge(alertIds[0]!, adminActor());
    expect(repeated).toEqual({ alert: acknowledged!.alert, changed: false });
    expect(await repository.acknowledge(alertIds[1]!, adminActor())).toMatchObject({
      changed: false,
      alert: { status: "ack", acknowledgedBy: adminId, acknowledgedAt: start },
    });
    expect(await repository.acknowledge(alertIds[2]!, adminActor())).toMatchObject({
      changed: false,
      alert: { status: "resolved", resolvedAt: new Date(start.getTime() + 3_000) },
    });
    expect(await repository.acknowledge(crypto.randomUUID(), adminActor())).toBeNull();
    // oxlint-disable-next-line one-var -- Read persisted events after the ACK assertions.
    const events = await database.db
      .select()
      .from(alertEvents)
      .where(eq(alertEvents.alertId, alertIds[0]!));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      alertId: alertIds[0],
      nodeId,
      transition: "acknowledged",
    });
    expect(
      await database.db
        .select({ transition: pushTasks.transition })
        .from(pushTasks)
        .where(eq(pushTasks.alertId, alertIds[0]!)),
    ).toEqual([{ transition: "acknowledged" }]);
  });

  test("rolls back the acknowledgement and event when its push task cannot be enqueued", async () => {
    const alertId = alertIds[3]!,
      constraintName = `push_task_ack_failure_${crypto.randomUUID().replaceAll("-", "")}`;
    await database.db.execute(
      sql.raw(
        `ALTER TABLE push_tasks ADD CONSTRAINT ${constraintName} CHECK (alert_id <> '${alertId}'::uuid)`,
      ),
    );

    try {
      await expect(repository.acknowledge(alertId, adminActor())).rejects.toThrow();
      const [unchanged] = await database.db.select().from(alerts).where(eq(alerts.id, alertId));
      expect(unchanged?.status).toBe("open");
      expect(
        await database.db.select().from(alertEvents).where(eq(alertEvents.alertId, alertId)),
      ).toHaveLength(0);
      expect(
        await database.db.select().from(pushTasks).where(eq(pushTasks.alertId, alertId)),
      ).toHaveLength(0);
    } finally {
      await database.db.execute(
        sql.raw(`ALTER TABLE push_tasks DROP CONSTRAINT ${constraintName}`),
      );
    }
  });

  test("rolls back the acknowledgement when its transition event cannot be inserted", async () => {
    const alertId = alertIds[4]!,
      constraintName = `alert_event_ack_failure_${crypto.randomUUID().replaceAll("-", "")}`;
    await database.db.execute(
      sql.raw(
        `ALTER TABLE alert_events ADD CONSTRAINT ${constraintName} CHECK (alert_id <> '${alertId}'::uuid)`,
      ),
    );

    try {
      await expect(repository.acknowledge(alertId, adminActor())).rejects.toThrow();
      const [unchanged] = await database.db.select().from(alerts).where(eq(alerts.id, alertId));
      expect(unchanged?.status).toBe("open");
      expect(
        await database.db.select().from(alertEvents).where(eq(alertEvents.alertId, alertId)),
      ).toHaveLength(0);
    } finally {
      await database.db.execute(
        sql.raw(`ALTER TABLE alert_events DROP CONSTRAINT ${constraintName}`),
      );
    }
  });

  test("rolls back a user ACK and releases its permission lock when event persistence fails", async () => {
    const rollbackNodeId = `alerts-rollback-${crypto.randomUUID()}`,
      username = `alerts-rollback-${crypto.randomUUID()}`,
      alertId = crypto.randomUUID(),
      constraintName = `alert_user_ack_failure_${crypto.randomUUID().replaceAll("-", "")}`;
    await database.db.insert(nodes).values({ nodeId: rollbackNodeId });
    // oxlint-disable-next-line one-var -- Create a user after the isolated node fixture.
    const [user] = await database.db
      .insert(appUsers)
      .values({ username, passwordHash: "integration-test-hash" })
      .returning({ id: appUsers.id });
    if (!user) {
      throw new Error("Expected inserted rollback-test user");
    }
    await database.db.insert(nodePermissions).values({
      userId: user.id,
      nodeId: rollbackNodeId,
      permission: "write",
    });
    await database.db.insert(alerts).values({
      id: alertId,
      nodeId: rollbackNodeId,
      type: "humidity_high",
      value: 81,
      status: "open",
    });
    await database.db.execute(
      sql.raw(
        `ALTER TABLE alert_events ADD CONSTRAINT ${constraintName} CHECK (alert_id <> '${alertId}'::uuid)`,
      ),
    );

    try {
      await expect(
        repository.acknowledge(alertId, { id: user.id, role: "user" }),
      ).rejects.toThrow();
      const [unchanged] = await database.db.select().from(alerts).where(eq(alerts.id, alertId));
      expect(unchanged).toMatchObject({ status: "open", acknowledgedByUserId: null });
      expect(
        await database.db.select().from(alertEvents).where(eq(alertEvents.alertId, alertId)),
      ).toHaveLength(0);
      expect(
        await accessRepository.revokeNodePermission({ userId: user.id, nodeId: rollbackNodeId }),
      ).toEqual({ kind: "revoked" });
    } finally {
      await database.db.execute(
        sql.raw(`ALTER TABLE alert_events DROP CONSTRAINT ${constraintName}`),
      );
      await database.db.delete(alertEvents).where(eq(alertEvents.nodeId, rollbackNodeId));
      await database.db.delete(alerts).where(eq(alerts.nodeId, rollbackNodeId));
      await database.db.delete(nodePermissions).where(eq(nodePermissions.nodeId, rollbackNodeId));
      await database.db.delete(appUsers).where(eq(appUsers.id, user.id));
      await database.db.delete(nodes).where(eq(nodes.nodeId, rollbackNodeId));
    }
  });

  test("concurrent acknowledgement and resolution never resurrects a resolved alert", async () => {
    const raceId = alertIds[3]!;
    await Promise.all([
      repository.acknowledge(raceId, adminActor()),
      database.db
        .update(alerts)
        .set({ status: "resolved", resolvedAt: new Date() })
        .where(and(eq(alerts.id, raceId), inArray(alerts.status, ["open", "ack"])))
        .returning(),
    ]);
    // oxlint-disable-next-line one-var -- Read the final state only after both concurrent operations settle.
    const [final] = await database.db.select().from(alerts).where(eq(alerts.id, raceId));
    expect(final?.status).toBe("resolved");
    expect((await repository.acknowledge(raceId, adminActor()))?.alert.status).toBe("resolved");
  });
});
