import { describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import type { AuthService } from "../../../src/modules/auth/service.ts";
import { pushRoutes } from "../../../src/modules/push/handle.ts";
import { PushService } from "../../../src/modules/push/service.ts";

const token = "a".repeat(43),
  request = (headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/push/devices", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      body: JSON.stringify({ device_id: "phone", token: "fcm-secret-token" }),
    });

describe("native push registration routes", () => {
  test("allows native bearer sessions and returns no device token", async () => {
    let storedCiphertext = "";
    const auth = {
      current: async () => ({ id: "user-id", username: "user", role: "user" as const }),
    };
    // oxlint-disable-next-line one-var -- Route test setup keeps the service separate from its auth stub.
    const push = new PushService(
      {
        findActiveSession: async () => "user-session-id",
        register: async (_session, _device, ciphertext) => {
          storedCiphertext = ciphertext;
        },
        unregister: async () => {},
      },
      { encrypt: async (value) => `encrypted:${value}` },
    );
    // oxlint-disable-next-line one-var -- Compose the test app after its injected dependencies.
    const app = new Elysia().use(pushRoutes(push, auth as unknown as AuthService));

    // oxlint-disable-next-line one-var -- Keep HTTP response assertions together after execution.
    const response = await app.handle(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "registered" });
    expect(storedCiphertext).toBe("encrypted:fcm-secret-token");
  });

  test("unregisters by the active session and maps malformed requests to a safe error", async () => {
    let removedSession = "";
    const auth = {
        current: async () => ({ id: "admin-id", username: "admin", role: "admin" as const }),
      },
      push = new PushService(
        {
          findActiveSession: async () => "admin-session-id",
          register: async () => {},
          unregister: async (session) => {
            removedSession = session.id;
          },
        },
        { encrypt: async (value) => value },
      ),
      app = new Elysia().use(pushRoutes(push, auth as unknown as AuthService));

    // oxlint-disable-next-line one-var -- Keep sequential DELETE and invalid-request response assertions distinct.
    const deleted = await app.handle(
      new Request("http://localhost/api/push/devices/phone", {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      }),
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ status: "unregistered" });
    expect(removedSession).toBe("admin-session-id");

    // oxlint-disable-next-line one-var -- The second response is evaluated after the DELETE assertions.
    const invalid = await app.handle(
      new Request("http://localhost/api/push/devices", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ device_id: "phone" }),
      }),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_request" });
  });

  test("rejects cookie/origin mutation channels and invalid bearer sessions", async () => {
    const auth = { current: async () => null },
      push = new PushService(
        {
          findActiveSession: async () => null,
          register: async () => {},
          unregister: async () => {},
        },
        { encrypt: async (value) => value },
      ),
      app = new Elysia().use(pushRoutes(push, auth as unknown as AuthService));

    expect((await app.handle(request({ cookie: "session=secret" }))).status).toBe(403);
    expect((await app.handle(request({ origin: "https://web.example" }))).status).toBe(403);
    expect((await app.handle(request())).status).toBe(401);
  });
});
