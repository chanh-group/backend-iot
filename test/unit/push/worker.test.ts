import { describe, expect, spyOn, test } from "bun:test";
import type {
  PushRecipient,
  PushTask,
  PushTaskResult,
} from "../../../src/modules/push/repository.ts";
import {
  createPushWorker,
  PushWorker,
  type PushWorkerReporter,
} from "../../../src/modules/push/worker.ts";

const task: PushTask = {
  id: "task-1",
  alertId: "alert-1",
  nodeId: "node-1",
  transition: "opened",
  attempts: 0,
  createdAt: new Date(),
};
// oxlint-disable-next-line one-var -- Keep task and recipient fixtures separately named.
const recipients: PushRecipient[] = [
  { registrationId: "registration-1", tokenCiphertext: "ciphertext-1" },
];

// oxlint-disable-next-line one-var, max-params -- Keep test controls explicit without adding a production abstraction.
const createWorker = (
  send: (input: {
    token: string;
    data: Record<string, string>;
    taskCreatedAt: Date;
  }) => Promise<
    | { outcome: "accepted" }
    | { outcome: "retry"; retryAfterMs?: number }
    | { outcome: "permanent_failure"; reason: "invalid_token" | "request_rejected" }
  >,
  decrypt: (ciphertext: string) => Promise<string> = async (value) => `plain:${value}`,
  attempts = 0,
  reporter: Partial<PushWorkerReporter> = {},
) => {
  let result: PushTaskResult | undefined;
  const worker = new PushWorker({
    repository: {
      processNext: async (process) => {
        result = await process({ ...task, attempts }, recipients);
        return result.kind === "failed"
          ? { kind: "processed", taskId: task.id, status: "failed", errorCode: result.errorCode }
          : { kind: "processed", taskId: task.id, status: result.kind };
      },
    },
    cipher: { decrypt },
    sender: { send },
    reporter: {
      databaseUnavailable: () => {},
      taskFailed: () => {},
      tokenDecryptionFailure: () => {},
      ...reporter,
    },
  });
  return { worker, result: () => result };
};

describe("FCM push worker", () => {
  test("polls until its abort signal is set and backs off when there is no work", async () => {
    const controller = new AbortController();
    let polls = 0;
    // oxlint-disable-next-line one-var -- The worker depends on the abortable polling fixture.
    const worker = new PushWorker({
      repository: {
        processNext: async () => {
          polls += 1;
          controller.abort();
          return { kind: "empty" };
        },
      },
      cipher: { decrypt: async (value) => value },
      sender: { send: async () => ({ outcome: "accepted" }) },
      reporter: {
        databaseUnavailable: () => {},
        taskFailed: () => {},
        tokenDecryptionFailure: () => {},
      },
    });

    await worker.run(controller.signal);
    expect(polls).toBe(1);
  });

  test("retries polling after database failures and reports only a generic event", async () => {
    const controller = new AbortController();
    let calls = 0,
      failures = 0;
    // oxlint-disable-next-line one-var -- Keep retry-loop worker dependent on its counters.
    const worker = new PushWorker({
      repository: {
        processNext: async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("database password must not be logged");
          }
          controller.abort();
          return { kind: "empty" };
        },
      },
      cipher: { decrypt: async (value) => value },
      sender: { send: async () => ({ outcome: "accepted" }) },
      reporter: {
        databaseUnavailable: () => {
          failures += 1;
        },
        taskFailed: () => {},
        tokenDecryptionFailure: () => {},
      },
    });

    await worker.run(controller.signal);
    expect(calls).toBe(2);
    expect(failures).toBe(1);
  });

  test("decrypts registered tokens, sends the alert transition, and records FCM acceptance only", async () => {
    let sent: unknown;
    const { worker, result } = createWorker(async (message) => {
      sent = message;
      return { outcome: "accepted" };
    });

    expect(await worker.processNext(new Date("2026-01-01T00:00:00Z"))).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "accepted",
    });
    expect(sent).toMatchObject({
      token: "plain:ciphertext-1",
      data: { alert_id: "alert-1", node_id: "node-1", transition: "opened" },
    });
    // oxlint-disable-next-line one-var -- Verify task age travels intact to the FCM sender.
    const { taskCreatedAt } = sent as { taskCreatedAt: Date };
    expect(taskCreatedAt).toEqual(task.createdAt);
    expect(result()).toEqual({ kind: "accepted", removeRegistrations: [] });
  });

  test("fails an expired task when FCM preparation crosses the deadline and stops fanout", async () => {
    const attemptedTokens: string[] = [];
    let result: PushTaskResult | undefined;
    // oxlint-disable-next-line one-var -- Worker closes over the outcome captured by its repository.
    const worker = new PushWorker({
      repository: {
        processNext: async (process) => {
          result = await process(task, [
            ...recipients,
            { registrationId: "registration-2", tokenCiphertext: "ciphertext-2" },
          ]);
          return result.kind === "failed"
            ? {
                kind: "processed",
                taskId: task.id,
                status: "failed",
                errorCode: result.errorCode,
              }
            : { kind: "processed", taskId: task.id, status: result.kind };
        },
      },
      cipher: { decrypt: async (value) => value },
      sender: {
        send: async ({ token }) => {
          attemptedTokens.push(token);
          return { outcome: "expired" };
        },
      },
      reporter: {
        databaseUnavailable: () => {},
        taskFailed: () => {},
        tokenDecryptionFailure: () => {},
      },
    });

    expect(await worker.processNext()).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "failed",
      errorCode: "task_expired",
    });
    expect(result).toEqual({
      kind: "failed",
      errorCode: "task_expired",
      removeRegistrations: [],
    });
    expect(attemptedTokens).toEqual(["ciphertext-1"]);
  });

  test("removes unregistered and undecryptable registrations without logging or leaking tokens", async () => {
    const { worker, result } = createWorker(async () => ({
      outcome: "permanent_failure",
      reason: "invalid_token",
    }));
    await worker.processNext();
    expect(result()).toEqual({
      kind: "accepted",
      removeRegistrations: [recipients[0]!],
    });

    let reported = 0;
    // oxlint-disable-next-line one-var -- Exercise corrupt ciphertext as a separate worker case.
    const cannotDecrypt = createWorker(
      async () => ({ outcome: "accepted" }),
      async () => {
        throw new Error("ciphertext must not be logged");
      },
      0,
      { tokenDecryptionFailure: () => (reported += 1) },
    );
    await cannotDecrypt.worker.processNext();
    expect(cannotDecrypt.result()).toEqual({
      kind: "retry",
      errorCode: "token_decryption_failed",
      delayMs: 1_000,
      removeRegistrations: [],
    });
    expect(reported).toBe(1);
  });

  test("backs off with a bounded delay and stops after the maximum attempts", async () => {
    const retry = createWorker(async () => ({ outcome: "retry", retryAfterMs: 600_000 }));
    expect(await retry.worker.processNext()).toMatchObject({ kind: "processed", status: "retry" });
    expect(retry.result()).toEqual({
      kind: "retry",
      errorCode: "fcm_retry",
      delayMs: 300_000,
      removeRegistrations: [],
    });

    // oxlint-disable-next-line one-var -- Exercise a rejected sender promise as a separate path.
    const senderError = createWorker(async () => {
      throw new Error("FCM error must not escape the worker");
    });
    await senderError.worker.processNext();
    expect(senderError.result()).toEqual({
      kind: "retry",
      errorCode: "fcm_retry",
      delayMs: 1_000,
      removeRegistrations: [],
    });

    // oxlint-disable-next-line one-var -- The max-attempt case uses a distinct task state.
    const lastAttempt = createWorker(
      async () => ({ outcome: "retry" }),
      async (value) => value,
      4,
    );
    expect(await lastAttempt.worker.processNext()).toMatchObject({
      kind: "processed",
      status: "failed",
      errorCode: "retry_exhausted",
    });
    expect(lastAttempt.result()).toEqual({
      kind: "failed",
      errorCode: "retry_exhausted",
      removeRegistrations: [],
    });
  });

  test("uses the sanitized fallback reporter for database, decrypt, and terminal failures", async () => {
    // oxlint-disable-next-line one-var -- Keep fallback reporter test dependencies grouped without a production helper.
    const log = spyOn(console, "error").mockImplementation(() => {}),
      controller = new AbortController(),
      worker = createPushWorker({
        repository: {
          processNext: async (process) => {
            const result = await process({ ...task, attempts: 4 }, recipients);
            return result.kind === "failed"
              ? {
                  kind: "processed",
                  taskId: task.id,
                  status: "failed",
                  errorCode: result.errorCode,
                }
              : { kind: "processed", taskId: task.id, status: result.kind };
          },
        },
        projectId: "test-project",
        accessTokenProvider: { getAccessToken: async () => "unused" },
        cipher: {
          decrypt: async () => {
            throw new Error("secret ciphertext");
          },
        },
      }),
      databaseFailureWorker = createPushWorker({
        repository: {
          processNext: async () => {
            throw new Error("secret database url");
          },
        },
        projectId: "test-project",
        accessTokenProvider: { getAccessToken: async () => "unused" },
        cipher: { decrypt: async (value) => value },
      });

    try {
      await worker.processNext();
      setTimeout(() => controller.abort(), 5);
      await databaseFailureWorker.run(controller.signal);
      expect(log.mock.calls.map(([value]) => value)).toEqual([
        JSON.stringify({ event: "push.token_decryption_failed" }),
        JSON.stringify({
          event: "push.task.failed",
          taskId: task.id,
          errorCode: "retry_exhausted",
        }),
        JSON.stringify({ event: "push.worker.database_unavailable" }),
      ]);
    } finally {
      log.mockRestore();
    }
  });

  test("reports terminal task failures after processing with only safe identifiers", async () => {
    // oxlint-disable-next-line one-var -- The worker and result accessor share the same fixture state.
    const reports: unknown[] = [],
      { worker, result } = createWorker(
        async () => ({ outcome: "permanent_failure", reason: "request_rejected" }),
        async (value) => value,
        0,
        { taskFailed: (taskId, errorCode) => reports.push({ taskId, errorCode }) },
      );
    expect(await worker.processNext()).toEqual({
      kind: "processed",
      taskId: task.id,
      status: "failed",
      errorCode: "request_rejected",
    });
    expect(result()).toEqual({
      kind: "failed",
      errorCode: "request_rejected",
      removeRegistrations: [],
    });
    expect(reports).toEqual([{ taskId: "task-1", errorCode: "request_rejected" }]);
  });
});
