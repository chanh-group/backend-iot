export interface FcmMessage {
  token: string;
  data: Record<string, string>;
}

export interface FcmAccessTokenProvider {
  getAccessToken: () => Promise<string>;
}

export type FcmSendResult =
  | { outcome: "accepted" }
  | { outcome: "retry"; retryAfterMs?: number }
  | { outcome: "permanent_failure"; reason: "invalid_token" | "request_rejected" };

interface FcmDependencies {
  accessTokenProvider: FcmAccessTokenProvider;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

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
  { accessTokenProvider, fetch: fetcher = fetch }: FcmDependencies,
) => ({
  send: async ({ token, data }: FcmMessage): Promise<FcmSendResult> => {
    let accessToken: string, response: Response;
    try {
      accessToken = await accessTokenProvider.getAccessToken();
    } catch {
      return { outcome: "retry" };
    }

    try {
      response = await fetcher(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ message: { token, data } }),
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
