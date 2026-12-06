import { afterAll, describe, expect, it } from "bun:test";
import { asc, eq, inArray } from "drizzle-orm";
import { createDbClient } from "../../src/infrastructure/db/client.ts";
import {
  adminUsers,
  alertEvents,
  alerts,
  appUsers,
  nodePermissions,
  nodes,
  pushTasks,
  readings,
} from "../../src/infrastructure/db/schema.ts";
import { createTelemetryStore } from "../../src/infrastructure/db/telemetry-store.ts";
import { createAuthServiceForDatabase } from "../../src/modules/auth/service.ts";
import { PgAlertsRepository } from "../../src/modules/alerts/pg.ts";
import { AlertsService } from "../../src/modules/alerts/service.ts";
import { createRealtimeAdapter } from "../../src/modules/realtime/handle.ts";
import { toRealtimeEvent } from "../../src/modules/realtime/mapping.ts";
import { requireDataTestDatabase } from "./require-isolated-config.ts";

const database = createDbClient(requireDataTestDatabase()),
  auth = createAuthServiceForDatabase(database.db),
  origin = "http://localhost";
let adapter: ReturnType<typeof createRealtimeAdapter> | undefined, socket: WebSocket | undefined;

// oxlint-disable-next-line one-var -- The test helper follows the module's independent dependency declarations.
const waitForMessages = async (messages: string[], expectedCount: number) => {
  const deadline = Date.now() + 3000;
  while (messages.length < expectedCount && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- Wait for delivery from the local WebSocket server.
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(messages).toHaveLength(expectedCount);
};

afterAll(async () => {
  socket?.close();
  adapter?.routes.server?.stop(true);
  await database.client.end();
});

describe("realtime persistence and authorization with PostgreSQL", () => {
  it("publishes committed readings and alert transitions; ACK repeats are not emitted; revoke blocks delivery", async () => {
    const adminUsername = `realtime-admin-${crypto.randomUUID()}`,
      appUsername = `realtime-user-${crypto.randomUUID()}`,
      nodeId = `realtime-${crypto.randomUUID()}`;
    let adminId: string | undefined,
      appUserId: string | undefined,
      sessionToken: string | undefined;
    try {
      const passwordHash = await Bun.password.hash("realtime-test-admin-password", {
          algorithm: "argon2id",
        }),
        [admin] = await database.db
          .insert(adminUsers)
          .values({ username: adminUsername, passwordHash })
          .returning({ id: adminUsers.id });
      if (!admin) {
        throw new Error("Expected isolated realtime admin row");
      }
      adminId = admin.id;
      // oxlint-disable-next-line one-var -- Create the application user only after the isolated admin row exists.
      const adminActor = { id: admin.id, role: "admin" as const },
        created = await auth.createUser(adminActor, appUsername, "realtime-test-user-password");
      if (created.kind !== "created") {
        throw new Error(`Could not create isolated realtime user: ${created.kind}`);
      }
      appUserId = created.user.id;
      await database.db.insert(nodes).values({ nodeId });
      expect(
        await auth.grantNodePermission(adminActor, {
          userId: appUserId,
          nodeId,
          permission: "write",
        }),
      ).toEqual({ kind: "granted" });
      // oxlint-disable-next-line one-var -- Authenticate only after inserting the node grant.
      const login = await auth.login(appUsername, "realtime-test-user-password", "127.0.0.1");
      if (login.kind !== "success") {
        throw new Error(`Could not create isolated realtime session: ${login.kind}`);
      }
      sessionToken = login.token;

      adapter = createRealtimeAdapter({
        origin,
        secure: false,
        currentSession: async (token) => {
          const user = await auth.current(token);
          return user ? { id: user.id, role: user.role } : null;
        },
        canReadNode: (actor, requestedNodeId) =>
          auth.hasNodePermission(actor, requestedNodeId, "read"),
      });
      adapter.routes.listen(0);
      socket = new WebSocket(`ws://127.0.0.1:${adapter.routes.server!.port}/ws`, {
        headers: { Cookie: `session=${sessionToken}`, Origin: origin },
      });
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("WebSocket connection timed out")), 3000);
        socket!.addEventListener(
          "open",
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        socket!.addEventListener(
          "error",
          () => {
            clearTimeout(timeout);
            reject(new Error("WebSocket connection failed"));
          },
          { once: true },
        );
      });

      // oxlint-disable-next-line one-var -- Register message capture after the socket's open handshake.
      const messages: string[] = [];
      socket.addEventListener("message", (event) => messages.push(String(event.data)));
      // oxlint-disable-next-line one-var -- Wire real persistence and alerts after the live socket is ready.
      const postCommit = {
          emit: (event: Parameters<typeof toRealtimeEvent>[0]) =>
            adapter!.hub.publish(toRealtimeEvent(event)),
        },
        store = createTelemetryStore(database.db, postCommit),
        alertService = new AlertsService(new PgAlertsRepository(database.db), postCommit),
        telemetry = {
          node_id: nodeId,
          temperature: 24,
          humidity: 40,
          gas: 500,
          fan: 0 as const,
          buzzer: 0 as const,
          mode: "auto",
          state: "normal",
          sensor_ok: true,
          rssi: -40,
          uptime: 1,
        },
        saveReading = (temperature: number, humidity: number, at: Date) =>
          store.saveIfActive({ ...telemetry, temperature, humidity }, at);

      // oxlint-disable-next-line one-var -- Begin the first DB transition after WebSocket setup.
      const firstAt = new Date("2026-12-06T12:00:00.000Z");
      expect(await saveReading(24, 40, firstAt)).toBe(true);
      await waitForMessages(messages, 1);
      expect(JSON.parse(messages[0]!)).toEqual({
        type: "reading",
        data: {
          node_id: nodeId,
          temperature: 24,
          humidity: 40,
          gas: 500,
          created_at: firstAt.toISOString(),
        },
      });
      expect(
        await database.db.select().from(readings).where(eq(readings.nodeId, nodeId)),
      ).toHaveLength(1);

      // oxlint-disable-next-line one-var -- Open the alert only after the initial reading is observed.
      const openedAt = new Date("2026-12-06T12:00:10.000Z");
      expect(await saveReading(25, 85, openedAt)).toBe(true);
      await waitForMessages(messages, 3);
      // oxlint-disable-next-line one-var -- Inspect event contents after awaiting the committed notifications.
      const eventsAfterOpen = messages.map(
        (message) =>
          JSON.parse(message) as {
            type: string;
            data: Record<string, unknown>;
          },
      );
      expect(
        eventsAfterOpen.some((event) => event.type === "reading" && event.data.humidity === 85),
      ).toBe(true);
      expect(
        eventsAfterOpen.some(
          (event) =>
            event.type === "alert" &&
            event.data.node_id === nodeId &&
            event.data.type === "humidity_high" &&
            event.data.status === "open",
        ),
      ).toBe(true);
      // oxlint-disable-next-line one-var -- Read the persisted alert after receiving its open transition.
      const [openedAlert] = await database.db
        .select()
        .from(alerts)
        .where(eq(alerts.nodeId, nodeId));
      expect(openedAlert?.status).toBe("open");
      if (!openedAlert) {
        throw new Error("Expected the committed humidity alert");
      }

      // oxlint-disable-next-line one-var -- Send ACK only after verifying the open transition persisted.
      const acknowledgement = await alertService.acknowledge(openedAlert.id, {
        id: appUserId,
        role: "user",
      });
      expect(acknowledgement).toMatchObject({ kind: "ok", alert: { status: "ack" } });
      await waitForMessages(messages, 4);
      expect(
        messages
          .map((message) => JSON.parse(message) as { type: string; data: Record<string, unknown> })
          .some(
            (event) =>
              event.type === "alert" &&
              event.data.id === openedAlert.id &&
              event.data.node_id === nodeId &&
              event.data.status === "ack",
          ),
      ).toBe(true);
      // oxlint-disable-next-line one-var -- Retry ACK after observing its first committed event.
      const repeatedAcknowledgement = await alertService.acknowledge(openedAlert.id, {
        id: appUserId,
        role: "user",
      });
      expect(repeatedAcknowledgement).toMatchObject({ kind: "ok", alert: { status: "ack" } });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(messages).toHaveLength(4);
      // oxlint-disable-next-line one-var -- Inspect DB transition history after the repeated ACK settles.
      const transitionsAfterRepeatedAck = await database.db
        .select({ transition: alertEvents.transition })
        .from(alertEvents)
        .where(eq(alertEvents.alertId, openedAlert.id))
        .orderBy(asc(alertEvents.id));
      expect(transitionsAfterRepeatedAck.map(({ transition }) => transition)).toEqual([
        "opened",
        "acknowledged",
      ]);

      // oxlint-disable-next-line one-var -- Resolve the acknowledged alert after the repeated-ACK assertions.
      const resolvedAt = new Date("2026-12-06T12:00:20.000Z");
      expect(await saveReading(26, 60, resolvedAt)).toBe(true);
      await waitForMessages(messages, 6);
      expect(
        messages
          .map((message) => JSON.parse(message) as { type: string; data: Record<string, unknown> })
          .some(
            (event) =>
              event.type === "alert" &&
              event.data.id === openedAlert.id &&
              event.data.node_id === nodeId &&
              event.data.status === "resolved",
          ),
      ).toBe(true);
      // oxlint-disable-next-line one-var -- Inspect final DB transition history after WS resolution delivery.
      const transitions = await database.db
        .select({ transition: alertEvents.transition })
        .from(alertEvents)
        .where(eq(alertEvents.alertId, openedAlert.id))
        .orderBy(asc(alertEvents.id));
      expect(transitions.map(({ transition }) => transition)).toEqual([
        "opened",
        "acknowledged",
        "resolved",
      ]);
      // oxlint-disable-next-line one-var -- Compare durable push jobs to the committed alert transition history.
      const pushTransitions = await database.db
        .select({ transition: pushTasks.transition })
        .from(pushTasks)
        .where(eq(pushTasks.alertId, openedAlert.id));
      expect(pushTransitions.map(({ transition }) => transition).sort()).toEqual([
        "acknowledged",
        "opened",
        "resolved",
      ]);

      expect(await auth.revokeNodePermission(adminActor, appUserId, nodeId)).toEqual({
        kind: "revoked",
      });
      expect(await saveReading(27, 40, new Date())).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(messages).toHaveLength(6);
      expect(socket.readyState).toBe(WebSocket.OPEN);

      // oxlint-disable-next-line one-var -- Observe close only after ACL-revocation behavior has been asserted.
      const closed = new Promise<number>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Revoked WebSocket did not close")),
          3000,
        );
        socket!.addEventListener(
          "close",
          (event) => {
            clearTimeout(timeout);
            resolve(event.code);
          },
          { once: true },
        );
      });
      await auth.logout(sessionToken);
      expect(await saveReading(28, 40, new Date())).toBe(true);
      expect(await closed).toBe(1008);
      expect(messages).toHaveLength(6);
    } finally {
      socket?.close();
      if (sessionToken) {
        await auth.logout(sessionToken);
      }
      if (appUserId) {
        await database.db.delete(nodePermissions).where(eq(nodePermissions.userId, appUserId));
        await database.db
          .delete(pushTasks)
          .where(
            inArray(
              pushTasks.alertId,
              database.db.select({ id: alerts.id }).from(alerts).where(eq(alerts.nodeId, nodeId)),
            ),
          );
        await database.db.delete(alertEvents).where(eq(alertEvents.nodeId, nodeId));
        await database.db.delete(alerts).where(eq(alerts.nodeId, nodeId));
        await database.db.delete(appUsers).where(eq(appUsers.id, appUserId));
      }
      await database.db.delete(readings).where(eq(readings.nodeId, nodeId));
      await database.db.delete(nodes).where(eq(nodes.nodeId, nodeId));
      if (adminId) {
        await database.db.delete(adminUsers).where(eq(adminUsers.id, adminId));
      }
    }
  });
});
