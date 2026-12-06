import { createFcmSender, type FcmAccessTokenProvider } from "./fcm.ts";
import type { FcmTokenDecryptor } from "./service.ts";
import type { PushTaskFailureCode, PushTaskResult, PushWorkerRepository } from "./repository.ts";

const Retry = { baseMs: 1_000, maxMs: 300_000, attempts: 5 } as const;

// oxlint-disable-next-line one-var -- Keep retry calculation named and independently testable.
const retryDelay = (attempt: number, retryAfterMs?: number) =>
  Math.min(Retry.maxMs, Math.max(retryAfterMs ?? 0, Retry.baseMs * 2 ** (attempt - 1)));

export interface PushWorkerReporter {
  databaseUnavailable: () => void;
  taskFailed: (taskId: string, errorCode: PushTaskFailureCode) => void;
  tokenDecryptionFailure: () => void;
}

// oxlint-disable-next-line one-var -- Keep the sanitized fallback reporter separate from worker construction.
const defaultReporter: PushWorkerReporter = {
  databaseUnavailable: () =>
    // oxlint-disable-next-line no-console -- Fallback is used when no application reporter is wired.
    console.error(JSON.stringify({ event: "push.worker.database_unavailable" })),
  taskFailed: (taskId, errorCode) =>
    // oxlint-disable-next-line no-console -- Only safe task ID and fixed error code are reported.
    console.error(JSON.stringify({ event: "push.task.failed", taskId, errorCode })),
  tokenDecryptionFailure: () =>
    // oxlint-disable-next-line no-console -- Report decryption/configuration failures without token data.
    console.error(JSON.stringify({ event: "push.token_decryption_failed" })),
};

export interface PushWorkerDependencies {
  repository: PushWorkerRepository;
  cipher: FcmTokenDecryptor;
  sender: { send: ReturnType<typeof createFcmSender>["send"] };
  reporter: PushWorkerReporter;
}

export class PushWorker {
  constructor(private readonly dependencies: PushWorkerDependencies) {}

  async run(signal: AbortSignal) {
    // oxlint-disable no-await-in-loop -- Polling and delivery must remain sequential.
    while (!signal.aborted) {
      try {
        const result = await this.processNext();
        if (result.kind !== "processed" && !signal.aborted) {
          await Bun.sleep(1_000);
        }
      } catch {
        this.report(() => this.dependencies.reporter.databaseUnavailable());
        if (!signal.aborted) {
          await Bun.sleep(1_000);
        }
      }
    }
    // oxlint-enable no-await-in-loop
  }

  private report(callback: () => void) {
    try {
      callback();
    } catch {
      // A reporting failure must not stop task processing.
    }
  }

  async processNext(now = new Date()) {
    // oxlint-disable-next-line one-var -- Repository result is needed after the processing callback commits.
    const { repository, cipher, sender, reporter } = this.dependencies,
      result = await repository.processNext(async (task, recipients): Promise<PushTaskResult> => {
        const removeRegistrations: typeof recipients = [],
          data = { alert_id: task.alertId, node_id: task.nodeId, transition: task.transition };
        let retryAfterMs: number | undefined,
          requestRejected = false,
          tokenDecryptionFailed = false,
          taskExpired = false;

        // oxlint-disable no-await-in-loop -- Keep delivery bounded and avoid unbounded concurrent FCM requests.
        // oxlint-disable no-continue -- Invalid registrations are skipped after scheduling their removal.
        for (const recipient of recipients) {
          let token: string;
          try {
            token = await cipher.decrypt(recipient.tokenCiphertext);
          } catch {
            tokenDecryptionFailed = true;
            continue;
          }

          try {
            const result = await sender.send({ token, data, taskCreatedAt: task.createdAt });
            if (result.outcome === "expired") {
              taskExpired = true;
              break;
            }
            if (result.outcome === "permanent_failure") {
              if (result.reason === "invalid_token") {
                removeRegistrations.push(recipient);
              } else {
                requestRejected = true;
              }
            } else if (result.outcome === "retry") {
              retryAfterMs = Math.max(retryAfterMs ?? 0, result.retryAfterMs ?? 0);
            }
          } catch {
            retryAfterMs = Math.max(retryAfterMs ?? 0, 0);
          }
        }
        // oxlint-enable no-await-in-loop, no-continue

        if (tokenDecryptionFailed) {
          try {
            reporter.tokenDecryptionFailure();
          } catch {
            // Reporting must not expose or change token processing.
          }
        }
        if (taskExpired) {
          return { kind: "failed", errorCode: "task_expired", removeRegistrations };
        }
        if (retryAfterMs !== undefined || tokenDecryptionFailed) {
          if (task.attempts + 1 >= Retry.attempts) {
            return { kind: "failed", errorCode: "retry_exhausted", removeRegistrations };
          }
          return {
            kind: "retry",
            errorCode: tokenDecryptionFailed ? "token_decryption_failed" : "fcm_retry",
            delayMs: retryDelay(task.attempts + 1, retryAfterMs),
            removeRegistrations,
          };
        }
        if (requestRejected) {
          return { kind: "failed", errorCode: "request_rejected", removeRegistrations };
        }
        return { kind: "accepted", removeRegistrations };
      }, now);
    if (result.kind === "processed" && result.status === "failed") {
      this.report(() => reporter.taskFailed(result.taskId, result.errorCode));
    }
    return result;
  }
}

// oxlint-disable-next-line one-var -- Keep worker composition separate from its constructor.
export const createPushWorker = (input: {
  repository: PushWorkerRepository;
  projectId: string;
  accessTokenProvider: FcmAccessTokenProvider;
  cipher: FcmTokenDecryptor;
  reporter?: PushWorkerReporter;
}) =>
  new PushWorker({
    repository: input.repository,
    sender: createFcmSender(input.projectId, { accessTokenProvider: input.accessTokenProvider }),
    cipher: input.cipher,
    reporter: input.reporter ?? defaultReporter,
  });
