import { and, asc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import {
  adminSessions,
  adminUsers,
  alerts,
  appUsers,
  nodePermissions,
  pushDeviceRegistrations,
  pushTasks,
  userSessions,
} from "../../infrastructure/db/schema.ts";
import {
  PushTaskMaxAgeMs,
  type PushRecipient,
  type PushTask,
  type PushTaskResult,
  type PushWorkerRepository,
} from "./repository.ts";

// oxlint-disable-next-line one-var -- Keep the age policy separate from the transition guard.
const isTransition = (value: string): value is PushTask["transition"] =>
  value === "opened" || value === "acknowledged" || value === "resolved";

export class PgPushWorkerRepository implements PushWorkerRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async processNext(
    process: (task: PushTask, recipients: PushRecipient[]) => Promise<PushTaskResult>,
    now: Date,
  ) {
    return this.db.transaction(async (tx) => {
      // With no persisted claim state, keep the global transaction lock through dispatch and task update.
      // Each recipient can hold it up to 25 seconds (10s ADC + 15s FCM); total time scales linearly.
      const [lock] = await tx.execute<{ acquired: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(731942081) AS acquired`,
      );
      if (!lock?.acquired) {
        return { kind: "busy" as const };
      }

      // oxlint-disable-next-line one-var -- Claim is performed only after acquiring the global advisory lock.
      const [row] = await tx
        .select({
          id: pushTasks.id,
          alertId: pushTasks.alertId,
          transition: pushTasks.transition,
          attempts: pushTasks.attempts,
          createdAt: pushTasks.createdAt,
          nodeId: alerts.nodeId,
        })
        .from(pushTasks)
        .innerJoin(alerts, eq(pushTasks.alertId, alerts.id))
        .where(and(eq(pushTasks.status, "pending"), lte(pushTasks.nextAttemptAt, now)))
        .orderBy(asc(pushTasks.nextAttemptAt), asc(pushTasks.createdAt), asc(pushTasks.id))
        .limit(1)
        .for("update", { skipLocked: true });

      if (!row) {
        return { kind: "empty" as const };
      }
      if (now.getTime() - row.createdAt.getTime() > PushTaskMaxAgeMs) {
        await tx
          .update(pushTasks)
          .set({ status: "failed", lastErrorCode: "task_expired" })
          .where(eq(pushTasks.id, row.id));
        return {
          kind: "processed" as const,
          taskId: row.id,
          status: "failed" as const,
          errorCode: "task_expired" as const,
        };
      }
      if (!isTransition(row.transition)) {
        await tx
          .update(pushTasks)
          .set({
            status: "failed",
            attempts: row.attempts + 1,
            lastErrorCode: "invalid_transition",
          })
          .where(eq(pushTasks.id, row.id));
        return {
          kind: "processed" as const,
          taskId: row.id,
          status: "failed" as const,
          errorCode: "invalid_transition" as const,
        };
      }

      // oxlint-disable-next-line one-var -- Recipient queries run in parallel within the claimed-task transaction.
      const task: PushTask = { ...row, transition: row.transition };
      // oxlint-disable-next-line one-var -- Admin and user recipient queries are distinct access paths.
      const [admins, users] = await Promise.all([
        tx
          .select({
            registrationId: pushDeviceRegistrations.id,
            tokenCiphertext: pushDeviceRegistrations.tokenCiphertext,
          })
          .from(pushDeviceRegistrations)
          .innerJoin(adminSessions, eq(pushDeviceRegistrations.adminSessionId, adminSessions.id))
          .innerJoin(adminUsers, eq(adminSessions.userId, adminUsers.id))
          .where(and(gt(adminSessions.expiresAt, now), eq(adminUsers.active, true))),
        tx
          .select({
            registrationId: pushDeviceRegistrations.id,
            tokenCiphertext: pushDeviceRegistrations.tokenCiphertext,
          })
          .from(pushDeviceRegistrations)
          .innerJoin(userSessions, eq(pushDeviceRegistrations.userSessionId, userSessions.id))
          .innerJoin(appUsers, eq(userSessions.userId, appUsers.id))
          .innerJoin(nodePermissions, eq(nodePermissions.userId, appUsers.id))
          .where(
            and(
              gt(userSessions.expiresAt, now),
              eq(appUsers.isActive, true),
              eq(nodePermissions.nodeId, row.nodeId),
              inArray(nodePermissions.permission, ["read", "write"]),
            ),
          ),
      ]);
      // oxlint-disable-next-line one-var -- Process the task after both recipient sets are resolved.
      const result = await process(task, [...admins, ...users]);

      if (result.removeRegistrations.length > 0) {
        await tx
          .delete(pushDeviceRegistrations)
          .where(
            or(
              ...result.removeRegistrations.map((registration) =>
                and(
                  eq(pushDeviceRegistrations.id, registration.registrationId),
                  eq(pushDeviceRegistrations.tokenCiphertext, registration.tokenCiphertext),
                ),
              ),
            ),
          );
      }

      let update;
      if (result.kind === "accepted") {
        update = {
          status: "accepted",
          attempts: row.attempts + 1,
          acceptedAt: now,
          lastErrorCode: null,
        };
      } else if (result.kind === "retry") {
        update = {
          attempts: row.attempts + 1,
          nextAttemptAt: new Date(now.getTime() + result.delayMs),
          lastErrorCode: result.errorCode,
        };
      } else {
        update = {
          status: "failed",
          attempts: row.attempts + 1,
          lastErrorCode: result.errorCode,
        };
      }
      await tx.update(pushTasks).set(update).where(eq(pushTasks.id, row.id));

      return result.kind === "failed"
        ? {
            kind: "processed" as const,
            taskId: row.id,
            status: "failed" as const,
            errorCode: result.errorCode,
          }
        : { kind: "processed" as const, taskId: row.id, status: result.kind };
    });
  }
}
