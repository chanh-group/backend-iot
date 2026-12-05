import { afterAll, describe, expect, test } from "bun:test";
import { authRoutes } from "../../../src/modules/auth/handle.ts";

let loginResult:
    | { kind: "invalid" }
    | { kind: "limited" }
    | {
        kind: "success";
        token: string;
        user: { id: string; username: string; role: "admin" };
      } = { kind: "invalid" },
  currentUser: { id: string; username: string; role: "admin" } | null = null,
  loggedOutToken: string | undefined,
  throwOnLogin = false;
const auth = {
    login: async () => {
      if (throwOnLogin) {
        throw new Error("private database error");
      }
      return loginResult;
    },
    current: async (token?: string) => (token === "opaque-session" ? currentUser : null),
    logout: async (token?: string) => {
      loggedOutToken = token;
    },
  },
  app = authRoutes(auth as never, "https://iot.example", true),
  requestBody = JSON.stringify({
    username: "admin",
    password: "a sufficiently long password",
  }),
  login = (headers: Record<string, string>) =>
    app.handle(
      new Request("https://iot.example/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: requestBody,
      }),
    );

// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
let server: ReturnType<typeof app.listen> | undefined;
// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
const serverPort = () => {
  const port = server?.server?.port;
  if (port === undefined) {
    throw new Error("Expected test server to be listening");
  }
  return port;
};
afterAll(() => server?.stop(true));

describe("auth request boundary", () => {
  test("rejects missing, null, and foreign Origin before authentication", async () => {
    expect((await login({})).status).toBe(403);
    expect((await login({ origin: "null" })).status).toBe(403);
    expect((await login({ origin: "https://evil.example" })).status).toBe(403);
  });

  test("requires exact same-origin and JSON for login", async () => {
    expect((await login({ origin: "https://iot.example" })).status).toBe(503);
    expect((await login({ origin: "https://iot.example:443" })).status).toBe(403);
    const form = await app.handle(
      new Request("https://iot.example/api/auth/login", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "username=admin&password=password",
      }),
    );
    expect(form.status).toBe(403);
  });

  test("sets a production-only host cookie, resolves me, and revokes on logout", async () => {
    loginResult = {
      kind: "success",
      token: "opaque-session",
      user: { id: "u1", username: "admin", role: "admin" },
    };
    currentUser = { id: "u1", username: "admin", role: "admin" };
    server = app.listen(0);
    const baseUrl = `http://127.0.0.1:${serverPort()}`,
      loggedIn = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
          cookie: "__Host-session=prior-session",
        },
        body: requestBody,
      });
    expect(loggedIn.status).toBe(200);
    expect(loggedOutToken).toBe("prior-session");
    expect(loggedIn.headers.get("set-cookie")).toContain("__Host-session=opaque-session");
    expect(loggedIn.headers.get("set-cookie")).toContain("HttpOnly");
    expect(loggedIn.headers.get("set-cookie")).toContain("Secure");
    expect(loggedIn.headers.get("set-cookie")).toContain("SameSite=Lax");

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const me = await app.handle(
      new Request("https://iot.example/api/auth/me", {
        headers: { cookie: "__Host-session=opaque-session" },
      }),
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user: currentUser });

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const logout = await app.handle(
      new Request("https://iot.example/api/auth/logout", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
          cookie: "__Host-session=opaque-session",
        },
        body: "{}",
      }),
    );
    expect(logout.status).toBe(200);
    expect(loggedOutToken).toBe("opaque-session");
  });

  test("sanitizes validation and internal errors and rejects cross-origin logout", async () => {
    const invalidBody = await app.handle(
      new Request("https://iot.example/api/auth/login", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );
    expect(invalidBody.status).toBe(400);
    expect(await invalidBody.json()).toEqual({ error: "invalid_request" });

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const forbiddenLogout = await fetch(`http://127.0.0.1:${serverPort()}/api/auth/logout`, {
      method: "POST",
      headers: { origin: "null", "content-type": "application/json" },
      body: "{}",
    });
    expect(forbiddenLogout.status).toBe(403);

    throwOnLogin = true;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const internalError = await fetch(`http://127.0.0.1:${serverPort()}/api/auth/login`, {
      method: "POST",
      headers: {
        origin: "https://iot.example",
        "content-type": "application/json",
      },
      body: requestBody,
    });
    expect(internalError.status).toBe(500);
    expect(await internalError.json()).toEqual({ error: "internal_error" });
    throwOnLogin = false;
  });

  test("constructs a local development cookie route", async () => {
    const localApp = authRoutes(auth as never, "http://localhost:3000", false);
    expect((await localApp.handle(new Request("http://localhost:3000/api/auth/me"))).status).toBe(
      401,
    );
  });

  test("maps throttling to 429 and unauthenticated me to 401", async () => {
    loginResult = { kind: "limited" };
    const throttled = await fetch(`http://127.0.0.1:${serverPort()}/api/auth/login`, {
      method: "POST",
      headers: {
        origin: "https://iot.example",
        "content-type": "application/json",
      },
      body: requestBody,
    });
    expect(throttled.status).toBe(429);
    loginResult = { kind: "invalid" };
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const invalid = await fetch(`http://127.0.0.1:${serverPort()}/api/auth/login`, {
      method: "POST",
      headers: {
        origin: "https://iot.example",
        "content-type": "application/json",
      },
      body: requestBody,
    });
    expect(invalid.status).toBe(401);
    currentUser = null;
    expect((await app.handle(new Request("https://iot.example/api/auth/me"))).status).toBe(401);
  });
});
