export const PushTaskMaxAgeMs = 60 * 60 * 1_000;

export type PushSession = { role: "admin"; id: string } | { role: "user"; id: string };

export interface PushTask {
  id: string;
  alertId: string;
  nodeId: string;
  transition: "opened" | "acknowledged" | "resolved";
  attempts: number;
  createdAt: Date;
}

export interface PushRecipient {
  registrationId: string;
  tokenCiphertext: string;
}

export type PushTaskResult =
  | { kind: "accepted"; removeRegistrations: PushRecipient[] }
  | {
      kind: "retry";
      errorCode: "fcm_retry" | "token_decryption_failed";
      delayMs: number;
      removeRegistrations: PushRecipient[];
    }
  | {
      kind: "failed";
      errorCode: "request_rejected" | "retry_exhausted" | "task_expired";
      removeRegistrations: PushRecipient[];
    };

export type PushTaskFailureCode =
  | "invalid_transition"
  | "request_rejected"
  | "retry_exhausted"
  | "task_expired";

export type PushWorkerStepResult =
  | { kind: "busy" | "empty" }
  | { kind: "processed"; taskId: string; status: "accepted" | "retry" }
  | {
      kind: "processed";
      taskId: string;
      status: "failed";
      errorCode: PushTaskFailureCode;
    };

export interface PushWorkerRepository {
  processNext: (
    process: (task: PushTask, recipients: PushRecipient[]) => Promise<PushTaskResult>,
    now: Date,
  ) => Promise<PushWorkerStepResult>;
}

export interface PushRepository {
  findActiveSession: (
    tokenHash: string,
    role: PushSession["role"],
    now: Date,
  ) => Promise<string | null>;
  register: (session: PushSession, deviceId: string, tokenCiphertext: string) => Promise<void>;
  unregister: (session: PushSession, deviceId: string) => Promise<void>;
}
