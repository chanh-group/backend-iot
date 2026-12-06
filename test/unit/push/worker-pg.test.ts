import { describe, expect, test } from "bun:test";
import { PushTaskMaxAgeMs } from "../../../src/modules/push/repository.ts";
import { PgPushWorkerRepository } from "../../../src/modules/push/worker-pg.ts";

const createDatabase = (
  input: {
    acquired?: boolean;
    selections?: unknown[];
  } = {},
) => {
  let selectIndex = 0;
  const updates: unknown[] = [],
    deletions: unknown[] = [];
  // oxlint-disable-next-line one-var -- The fake transaction closes over recorded writes.
  const transaction = {
    execute: async () => [{ acquired: input.acquired ?? true }],
    select: () => {
      const index = selectIndex++,
        query = {
          from: () => query,
          innerJoin: () => query,
          where: () => query,
          orderBy: () => query,
          limit: () => query,
          for: () => query,
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve(input.selections?.[index] ?? []).then(resolve),
        };
      return query;
    },
    update: () => ({
      set: (value: unknown) => {
        updates.push(value);
        return { where: async () => {} };
      },
    }),
    delete: () => ({
      where: async (value: unknown) => {
        deletions.push(value);
      },
    }),
  };
  // oxlint-disable-next-line one-var -- Database facade wraps the fake transaction.
  const db = {
    transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) =>
      callback(transaction),
  };
  return { db, updates, deletions, selections: () => selectIndex };
};

// oxlint-disable-next-line one-var -- Keep task and recipient fixtures separately readable.
const task = {
  id: "task-1",
  alertId: "alert-1",
  transition: "opened",
  attempts: 1,
  createdAt: new Date("2025-12-31T23:00:00.000Z"),
  nodeId: "node-1",
};
// oxlint-disable-next-line one-var -- Keep task and recipient fixtures separately readable.
const recipients = [
  { registrationId: "admin-registration", tokenCiphertext: "admin-cipher" },
  { registrationId: "user-registration", tokenCiphertext: "user-cipher" },
];
// oxlint-disable-next-line one-var -- Shared deterministic clock for adapter tests.
const now = new Date("2026-01-01T00:00:00Z");

describe("PgPushWorkerRepository", () => {
  test("takes one global advisory lock before claiming eligible tasks", async () => {
    const database = createDatabase({ acquired: false }),
      repository = new PgPushWorkerRepository(
        database.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    expect(
      await repository.processNext(
        async () => ({ kind: "accepted", removeRegistrations: [] }),
        now,
      ),
    ).toEqual({ kind: "busy" });
    expect(database.selections()).toBe(0);
  });

  test("returns empty when the singleton claim has no eligible pending task", async () => {
    const database = createDatabase(),
      repository = new PgPushWorkerRepository(
        database.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    expect(
      await repository.processNext(
        async () => ({ kind: "accepted", removeRegistrations: [] }),
        now,
      ),
    ).toEqual({ kind: "empty" });
    expect(database.selections()).toBe(1);
  });

  test("dispatches tasks at the one-hour age boundary", async () => {
    expect(now.getTime() - task.createdAt.getTime()).toBe(PushTaskMaxAgeMs);
    const database = createDatabase({ selections: [[task], [recipients[0]], [recipients[1]]] }),
      repository = new PgPushWorkerRepository(
        database.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    let dispatched = false;
    expect(
      await repository.processNext(async () => {
        dispatched = true;
        return { kind: "accepted", removeRegistrations: [] };
      }, now),
    ).toMatchObject({ kind: "processed", status: "accepted" });
    expect(dispatched).toBe(true);
  });

  test("fails tasks older than one hour before resolving recipients", async () => {
    const expiredTask = { ...task, createdAt: new Date(task.createdAt.getTime() - 1) },
      database = createDatabase({ selections: [[expiredTask]] }),
      repository = new PgPushWorkerRepository(
        database.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    let dispatched = false;
    expect(
      await repository.processNext(async () => {
        dispatched = true;
        return { kind: "accepted", removeRegistrations: [] };
      }, now),
    ).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "failed",
      errorCode: "task_expired",
    });
    expect(dispatched).toBe(false);
    expect(database.selections()).toBe(1);
    expect(database.updates).toEqual([{ status: "failed", lastErrorCode: "task_expired" }]);
  });

  test("sends only resolved active-recipient rows and atomically accepts/removes registrations", async () => {
    const database = createDatabase({ selections: [[task], [recipients[0]], [recipients[1]]] }),
      repository = new PgPushWorkerRepository(
        database.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    let received: unknown;
    // oxlint-disable-next-line one-var -- Capture the result after the callback records its inputs.
    const outcome = await repository.processNext(async (claimed, resolved) => {
      received = { claimed, resolved };
      return { kind: "accepted", removeRegistrations: [recipients[0]!] };
    }, now);

    expect(outcome).toEqual({ kind: "processed", taskId: task.id, status: "accepted" });
    expect(received).toEqual({ claimed: task, resolved: recipients });
    expect(database.updates).toEqual([
      { status: "accepted", attempts: 2, acceptedAt: now, lastErrorCode: null },
    ]);
    expect(database.deletions).toHaveLength(1);
  });

  test("schedules a bounded retry or permanently fails a task using safe error codes", async () => {
    const retryDb = createDatabase({ selections: [[task], [], []] }),
      retryRepository = new PgPushWorkerRepository(
        retryDb.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    await retryRepository.processNext(
      async () => ({
        kind: "retry",
        errorCode: "fcm_retry",
        delayMs: 1_000,
        removeRegistrations: [],
      }),
      now,
    );
    expect(retryDb.updates).toEqual([
      { attempts: 2, nextAttemptAt: new Date(now.getTime() + 1_000), lastErrorCode: "fcm_retry" },
    ]);

    // oxlint-disable-next-line one-var -- Validate the failed status in a separate repository call.
    const failedDb = createDatabase({ selections: [[task], [], []] }),
      failedRepository = new PgPushWorkerRepository(
        failedDb.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    await failedRepository.processNext(
      async () => ({ kind: "failed", errorCode: "request_rejected", removeRegistrations: [] }),
      now,
    );
    expect(failedDb.updates).toEqual([
      { status: "failed", attempts: 2, lastErrorCode: "request_rejected" },
    ]);
  });

  test("fails invalid persisted transitions without dispatching", async () => {
    const database = createDatabase({ selections: [[{ ...task, transition: "invalid" }]] }),
      repository = new PgPushWorkerRepository(
        database.db as unknown as ConstructorParameters<typeof PgPushWorkerRepository>[0],
      );
    expect(
      await repository.processNext(async () => {
        throw new Error("should not dispatch");
      }, now),
    ).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "failed",
      errorCode: "invalid_transition",
    });
    expect(database.updates).toEqual([
      { status: "failed", attempts: 2, lastErrorCode: "invalid_transition" },
    ]);
    expect(database.selections()).toBe(1);
  });
});
