import type { Telemetry } from "../telemetry/validate.ts";
import type { Alert } from "./alerts/repository.ts";

export type PostCommitEvent =
  | { type: "telemetry.received"; telemetry: Telemetry; receivedAt: Date }
  | {
      type: "alert.opened" | "alert.resolved" | "alert.acknowledged";
      alert: Omit<Pick<Alert, "id" | "nodeId" | "type" | "value" | "status">, "status"> & {
        status: "open" | "ack" | "resolved";
      };
      occurredAt: Date;
    };

export interface PostCommitFailure {
  eventType: PostCommitEvent["type"];
  reason: "emitter_failed";
}

export interface PostCommitEmitter {
  emit: (event: PostCommitEvent) => void | Promise<void>;
  onError?: (failure: PostCommitFailure) => void | Promise<void>;
}

export const emitPostCommit = (emitter: PostCommitEmitter | undefined, event: PostCommitEvent) => {
  if (emitter) {
    void Promise.resolve()
      .then(() => emitter.emit(event))
      .catch(() => {
        try {
          void Promise.resolve(
            emitter.onError?.({ eventType: event.type, reason: "emitter_failed" }),
          ).catch(() => {});
        } catch {
          // Reporting failures must not escape the post-commit hook either.
        }
      });
  }
};
