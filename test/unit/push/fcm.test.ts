import { describe, expect, test } from "bun:test";
import { createFcmSender } from "../../../src/modules/push/fcm.ts";

describe("FCM HTTP v1 sender", () => {
  test("uses the injected bearer token and reports only FCM acceptance", async () => {
    let request: RequestInit | undefined;
    const sender = createFcmSender("project/name", {
      accessTokenProvider: { getAccessToken: async () => "short-lived-access-token" },
      fetch: async (input, init) => {
        expect(input).toBe("https://fcm.googleapis.com/v1/projects/project%2Fname/messages:send");
        request = init;
        return new Response("{}", { status: 200 });
      },
    });

    expect(await sender.send({ token: "device-token", data: { alert_id: "alert-1" } })).toEqual({
      outcome: "accepted",
    });
    expect(request?.headers).toEqual({
      authorization: "Bearer short-lived-access-token",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(request?.body))).toEqual({
      message: { token: "device-token", data: { alert_id: "alert-1" } },
    });
  });

  test("classifies invalid registration tokens as permanent failures", async () => {
    const sender = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () =>
        Response.json({ error: { details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 }),
    });
    expect(await sender.send({ token: "invalid", data: {} })).toEqual({
      outcome: "permanent_failure",
      reason: "invalid_token",
    });
  });

  test("retries an unclassified not-found response instead of assuming the token is invalid", async () => {
    const sender = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () =>
        Response.json({ error: { message: "project not found" } }, { status: 404 }),
    });
    expect(await sender.send({ token: "token", data: {} })).toEqual({ outcome: "retry" });
  });

  test("returns a retry delay for throttling and retries network/credential failures", async () => {
    const throttled = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () => new Response("", { status: 429, headers: { "retry-after": "3" } }),
    });
    expect(await throttled.send({ token: "token", data: {} })).toEqual({
      outcome: "retry",
      retryAfterMs: 3000,
    });

    // oxlint-disable-next-line one-var -- Separate senders make each failure source explicit.
    const providerError = createFcmSender("project", {
      accessTokenProvider: {
        getAccessToken: async () => {
          throw new Error("provider unavailable");
        },
      },
    });
    expect(await providerError.send({ token: "token", data: {} })).toEqual({ outcome: "retry" });

    // oxlint-disable-next-line one-var -- Separate senders make each failure source explicit.
    const networkError = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () => {
        throw new Error("network unavailable");
      },
    });
    expect(await networkError.send({ token: "token", data: {} })).toEqual({ outcome: "retry" });
  });

  test("rejects malformed requests without retrying", async () => {
    const sender = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () => new Response("", { status: 400 }),
    });
    expect(await sender.send({ token: "token", data: {} })).toEqual({
      outcome: "permanent_failure",
      reason: "request_rejected",
    });
  });
});
