import { describe, expect, test } from "bun:test";
import { createFcmSender } from "../../../src/modules/push/fcm.ts";
import { PushTaskMaxAgeMs } from "../../../src/modules/push/repository.ts";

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

    expect(
      await sender.send({
        token: "device-token",
        data: { alert_id: "alert-1", node_id: "node-1", transition: "opened" },
        taskCreatedAt: new Date(Date.now() + 10_000),
      }),
    ).toEqual({
      outcome: "accepted",
    });
    expect(request?.headers).toEqual({
      authorization: "Bearer short-lived-access-token",
      "content-type": "application/json",
    });
    // oxlint-disable-next-line one-var -- Inspect the serialized request after the send completes.
    const payload = JSON.parse(String(request?.body));
    expect(payload).toEqual({
      message: {
        token: "device-token",
        data: { alert_id: "alert-1", node_id: "node-1", transition: "opened" },
        notification: {
          title: "Alert update",
          body: "Open the app to view the latest status.",
        },
        android: { ttl: "3600s", priority: "high" },
      },
    });
    expect(JSON.stringify(payload.message.notification)).not.toContain("alert-1");
    expect(JSON.stringify(payload.message.notification)).not.toContain("node-1");
    expect(JSON.stringify(payload.message.notification)).not.toContain("opened");
  });

  test("clamps Android TTL payload values to zero through one hour", async () => {
    const now = Date.now(),
      payloads: { message: { android: { ttl: string } } }[] = [],
      sender = createFcmSender("project", {
        accessTokenProvider: { getAccessToken: async () => "access-token" },
        now: () => now,
        fetch: async (_input, init) => {
          payloads.push(JSON.parse(String(init?.body)));
          return new Response("{}", { status: 200 });
        },
      });

    await Promise.all(
      [
        new Date(now - PushTaskMaxAgeMs),
        new Date(now - PushTaskMaxAgeMs + 30 * 60 * 1_000),
        new Date(now + 10_000),
      ].map((taskCreatedAt) => sender.send({ token: "token", data: {}, taskCreatedAt })),
    );
    expect(payloads.map(({ message }) => message.android.ttl)).toEqual(["0s", "1800s", "3600s"]);
  });

  test("skips without an FCM request when ADC acquisition crosses the one-hour boundary", async () => {
    const taskCreatedAt = new Date(0);
    let dispatchTime = taskCreatedAt.getTime() + PushTaskMaxAgeMs - 1,
      fetchCalls = 0;
    // oxlint-disable-next-line one-var -- Sender creation follows mutable clock initialization.
    const sender = createFcmSender("project", {
      accessTokenProvider: {
        getAccessToken: async () => {
          dispatchTime += 2;
          return "access-token";
        },
      },
      now: () => dispatchTime,
      fetch: async () => {
        fetchCalls += 1;
        return new Response("{}", { status: 200 });
      },
    });

    expect(await sender.send({ token: "token", data: {}, taskCreatedAt })).toEqual({
      outcome: "expired",
    });
    expect(fetchCalls).toBe(0);
  });

  test("classifies invalid registration tokens as permanent failures", async () => {
    const sender = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () =>
        Response.json({ error: { details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 }),
    });
    expect(await sender.send({ token: "invalid", data: {}, taskCreatedAt: new Date() })).toEqual({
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
    expect(await sender.send({ token: "token", data: {}, taskCreatedAt: new Date() })).toEqual({
      outcome: "retry",
    });
  });

  test("returns a retry delay for throttling and retries network/credential failures", async () => {
    const throttled = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () => new Response("", { status: 429, headers: { "retry-after": "3" } }),
    });
    expect(await throttled.send({ token: "token", data: {}, taskCreatedAt: new Date() })).toEqual({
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
    expect(
      await providerError.send({ token: "token", data: {}, taskCreatedAt: new Date() }),
    ).toEqual({ outcome: "retry" });

    // oxlint-disable-next-line one-var -- Separate senders make each failure source explicit.
    const networkError = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () => {
        throw new Error("network unavailable");
      },
    });
    expect(
      await networkError.send({ token: "token", data: {}, taskCreatedAt: new Date() }),
    ).toEqual({ outcome: "retry" });
  });

  test("bounds ADC acquisition and the FCM request independently", async () => {
    const stuckCredentials = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: () => new Promise<string>(() => {}) },
      accessTokenTimeoutMs: 1,
      fetch: async () => {
        throw new Error("fetch must not run without credentials");
      },
    });
    expect(
      await stuckCredentials.send({ token: "token", data: {}, taskCreatedAt: new Date() }),
    ).toEqual({
      outcome: "retry",
    });

    // oxlint-disable-next-line one-var -- Exercise the independent HTTP timeout after the ADC timeout.
    const stuckFcm = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetchTimeoutMs: 1,
      fetch: async (_input, init) => {
        const signal = init?.signal;
        if (!signal) {
          throw new Error("FCM request must carry an abort signal");
        }
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });
    expect(await stuckFcm.send({ token: "token", data: {}, taskCreatedAt: new Date() })).toEqual({
      outcome: "retry",
    });
  });

  test("rejects malformed requests without retrying", async () => {
    const sender = createFcmSender("project", {
      accessTokenProvider: { getAccessToken: async () => "access-token" },
      fetch: async () => new Response("", { status: 400 }),
    });
    expect(await sender.send({ token: "token", data: {}, taskCreatedAt: new Date() })).toEqual({
      outcome: "permanent_failure",
      reason: "request_rejected",
    });
  });
});
