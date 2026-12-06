import { PushTaskMaxAgeMs } from "./repository.ts";

export interface FcmMessage {
  token: string;
  data: Record<string, string>;
  taskCreatedAt: Date;
}

export interface FcmAccessTokenProvider {
  getAccessToken: () => Promise<string>;
}

export type FcmSendResult =
  | { outcome: "accepted" }
  | { outcome: "expired" }
  | { outcome: "retry"; retryAfterMs?: number }
  | { outcome: "permanent_failure"; reason: "invalid_token" | "request_rejected" };

interface FcmDependencies {
  accessTokenProvider: FcmAccessTokenProvider;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  accessTokenTimeoutMs?: number;
  fetchTimeoutMs?: number;
  now?: () => number;
}

const FcmPolicy = { accessTokenTimeoutMs: 10_000, fetchTimeoutMs: 15_000 } as const;

// oxlint-disable-next-line one-var -- Retry-After parsing is an independent sender helper.
const retryAfterMs = (value: string | null, now: number): number | undefined => {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value),
    date = Date.parse(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
};

// oxlint-disable-next-line one-var -- Keep the public sender factory distinct from its private helper.
export const createFcmSender = (
  projectId: string,
  {
    accessTokenProvider,
    fetch: fetcher = fetch,
    accessTokenTimeoutMs = FcmPolicy.accessTokenTimeoutMs,
    fetchTimeoutMs = FcmPolicy.fetchTimeoutMs,
    now = Date.now,
  }: FcmDependencies,
) => ({
  send: async ({ token, data, taskCreatedAt }: FcmMessage): Promise<FcmSendResult> => {
    let accessToken: string, response: Response, timer: ReturnType<typeof setTimeout> | undefined;
    // Bound the worker wait; the injected provider API does not expose request cancellation.
    try {
      accessToken = await Promise.race([
        accessTokenProvider.getAccessToken(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("FCM access token request timed out")),
            accessTokenTimeoutMs,
          );
        }),
      ]);
    } catch {
      return { outcome: "retry" };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }

    const remainingMs = taskCreatedAt.getTime() + PushTaskMaxAgeMs - now();
    if (remainingMs < 0) {
      return { outcome: "expired" };
    }
    // oxlint-disable-next-line one-var -- Only dispatch after the remaining-lifetime check.
    const ttlSeconds = Math.min(PushTaskMaxAgeMs / 1_000, Math.floor(remainingMs / 1_000));

    try {
      response = await fetcher(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
        {
          method: "POST",
          signal: AbortSignal.timeout(fetchTimeoutMs),
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token,
              data,
              notification: {
                title: "Alert update",
                body: "Open the app to view the latest status.",
              },
              android: { ttl: `${ttlSeconds}s`, priority: "high" },
            },
          }),
        },
      );
    } catch {
      return { outcome: "retry" };
    }

    if (response.ok) {
      return { outcome: "accepted" };
    }
    if (response.status === 404) {
      try {
        const body: unknown = await response.json();
        if (
          typeof body === "object" &&
          body !== null &&
          "error" in body &&
          typeof body.error === "object" &&
          body.error !== null &&
          "details" in body.error &&
          Array.isArray(body.error.details) &&
          body.error.details.some(
            (detail) =>
              typeof detail === "object" &&
              detail !== null &&
              "errorCode" in detail &&
              detail.errorCode === "UNREGISTERED",
          )
        ) {
          return { outcome: "permanent_failure", reason: "invalid_token" };
        }
      } catch {
        return { outcome: "retry" };
      }
    }
    if (response.status === 400) {
      return { outcome: "permanent_failure", reason: "request_rejected" };
    }
    return {
      outcome: "retry",
      retryAfterMs: retryAfterMs(response.headers.get("retry-after"), Date.now()),
    };
  },
});
