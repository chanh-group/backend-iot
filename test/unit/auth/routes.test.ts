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
  currentUser: { id: string; username: string; role: "admin" | "user" } | null = null,
  grantedPermission: "read" | "write" | undefined,
  loggedOutToken: string | undefined,
  throwOnLogin = false,
  createUserConflict = false,
  missingPermissionTarget = false,
  revokeMissingGrant = false,
  disableMissingUser = false;
const auth = {
    login: async () => {
      if (throwOnLogin) {
        throw new Error("private database error");
      }
      return loginResult;
    },
    current: async (token?: string) =>
      token === "opaque-session" || token === "s".repeat(43) ? currentUser : null,
    logout: async (token?: string) => {
      loggedOutToken = token;
    },
    createUser: async (actor: { role: "admin" | "user" }, username: string) => {
      if (actor.role !== "admin") {
        return { kind: "forbidden" as const };
      }
      if (createUserConflict) {
        return { kind: "conflict" as const };
      }
      return {
        kind: "created" as const,
        user: { id: "user-id", username, role: "user" as const },
      };
    },
    grantNodePermission: async (_actor: unknown, input: { permission?: "read" | "write" }) => {
      grantedPermission = input.permission;
      return missingPermissionTarget
        ? { kind: "not_found" as const }
        : { kind: "granted" as const };
    },
    revokeNodePermission: async (actor: { role: "admin" | "user" }) => {
      if (actor.role !== "admin") {
        return { kind: "forbidden" as const };
      }
      return revokeMissingGrant ? { kind: "not_found" as const } : { kind: "revoked" as const };
    },
    disableUser: async (actor: { role: "admin" | "user" }) => {
      if (actor.role !== "admin") {
        return { kind: "forbidden" as const };
      }
      return disableMissingUser ? { kind: "not_found" as const } : { kind: "disabled" as const };
    },
    listUsers: async (actor: { role: "admin" | "user" }) => {
      if (actor.role !== "admin") {
        return { kind: "forbidden" as const };
      }
      return {
        kind: "listed" as const,
        users: [
          {
            id: "u1",
            username: "operator",
            isActive: true,
            createdAt: new Date("2026-12-08T10:00:00Z"),
            permissions: [{ nodeId: "kho_A_01", permission: "write" as const }],
          },
        ],
      };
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
  test("native login returns the opaque session only without Origin and native logout revokes Bearer sessions", async () => {
    const nativeToken = "s".repeat(43);
    loginResult = {
      kind: "success",
      token: nativeToken,
      user: { id: "u1", username: "admin", role: "admin" },
    };
    server ??= app.listen(0);
    // oxlint-disable-next-line one-var -- Keep the native login request helper separate from subsequent assertions.
    const nativeLogin = (headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${serverPort()}/api/auth/native/login`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: requestBody,
      });
    expect((await nativeLogin({ origin: "https://iot.example" })).status).toBe(403);
    expect((await nativeLogin({ authorization: `Bearer ${nativeToken}` })).status).toBe(403);
    expect((await nativeLogin({ cookie: "__Host-session=opaque-session" })).status).toBe(403);
    // oxlint-disable-next-line one-var -- Assert the successful native login independently.
    const response = await nativeLogin();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      user: { id: "u1", username: "admin", role: "admin" },
      token: nativeToken,
    });
    currentUser = { id: "u1", username: "admin", role: "admin" };
    // oxlint-disable-next-line one-var -- Verify native identity before logout assertions.
    const me = await app.handle(
      new Request("https://iot.example/api/auth/me", {
        headers: { authorization: `Bearer ${nativeToken}` },
      }),
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user: currentUser });
    expect(
      (
        await app.handle(
          new Request("https://iot.example/api/auth/me", {
            headers: {
              authorization: `Bearer ${nativeToken}`,
              origin: "https://iot.example",
            },
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.handle(
          new Request("https://iot.example/api/auth/me", {
            headers: {
              authorization: `Bearer ${nativeToken}`,
              cookie: "__Host-session=opaque-session",
            },
          }),
        )
      ).status,
    ).toBe(403);
    // oxlint-disable-next-line one-var -- Logout assertion follows native login verification.
    const logout = await app.handle(
      new Request("https://iot.example/api/auth/native/logout", {
        method: "POST",
        headers: { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(logout.status).toBe(200);
    expect(loggedOutToken).toBe(nativeToken);
    expect(
      (
        await app.handle(
          new Request("https://iot.example/api/auth/native/logout", {
            method: "POST",
            headers: { origin: "https://iot.example", authorization: `Bearer ${nativeToken}` },
            body: "{}",
          }),
        )
      ).status,
    ).toBe(403);
  });
  test("rejects missing, null, and foreign Origin before authentication", async () => {
    expect((await login({})).status).toBe(403);
    expect((await login({ origin: "null" })).status).toBe(403);
    expect((await login({ origin: "https://evil.example" })).status).toBe(403);
  });

  test("requires exact same-origin and JSON for login", async () => {
    expect((await login({ origin: "https://iot.example" })).status).toBe(503);
    expect((await login({ origin: "https://iot.example:443" })).status).toBe(403);
    expect(
      (
        await login({
          origin: "https://iot.example",
          authorization: `Bearer ${"s".repeat(43)}`,
        })
      ).status,
    ).toBe(403);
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

  test("requires admin session for account creation and node permission grants", async () => {
    currentUser = { id: "u1", username: "admin", role: "admin" };
    const createUser = await app.handle(
      new Request("https://iot.example/api/users", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
          cookie: "__Host-session=opaque-session",
        },
        body: JSON.stringify({ username: "new-user", password: "long-enough-user-password" }),
      }),
    );
    expect(createUser.status).toBe(200);
    expect(await createUser.json()).toEqual({
      user: { id: "user-id", username: "new-user", role: "user" },
    });

    // oxlint-disable-next-line one-var -- Grant request follows the independent create-user assertion.
    const grantUrl =
        "https://iot.example/api/users/00000000-0000-4000-8000-000000000001/nodes/node-1/permission",
      grantRequest = (body: string) =>
        app.handle(
          new Request(grantUrl, {
            method: "POST",
            headers: {
              origin: "https://iot.example",
              "content-type": "application/json",
              cookie: "__Host-session=opaque-session",
            },
            body,
          }),
        ),
      grant = await grantRequest("{}");
    expect(grant.status).toBe(200);
    expect(await grant.json()).toEqual({ status: "ok" });
    expect(grantedPermission).toBeUndefined();
    expect((await grantRequest(JSON.stringify({ permission: "write" }))).status).toBe(200);
    expect(grantedPermission).toBe("write");
    expect((await grantRequest(JSON.stringify({ permission: "admin" }))).status).toBe(400);

    createUserConflict = true;
    // oxlint-disable-next-line one-var -- Verify duplicate account response separately from success.
    const duplicate = await app.handle(
      new Request("https://iot.example/api/users", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
          cookie: "__Host-session=opaque-session",
        },
        body: JSON.stringify({ username: "new-user", password: "long-enough-user-password" }),
      }),
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "username_unavailable" });
    createUserConflict = false;

    missingPermissionTarget = true;
    // oxlint-disable-next-line one-var -- Verify missing FK targets map to a sanitized 404.
    const missingTarget = await app.handle(
      new Request(
        "https://iot.example/api/users/00000000-0000-4000-8000-000000000001/nodes/node-1/permission",
        {
          method: "POST",
          headers: {
            origin: "https://iot.example",
            "content-type": "application/json",
            cookie: "__Host-session=opaque-session",
          },
          body: JSON.stringify({ permission: "write" }),
        },
      ),
    );
    expect(missingTarget.status).toBe(404);
    expect(await missingTarget.json()).toEqual({ error: "not_found" });
    missingPermissionTarget = false;

    // oxlint-disable-next-line one-var -- Mutation request helper follows setup and uses active test state.
    const adminMutation = (path: string, origin = "https://iot.example") =>
      app.handle(
        new Request(`https://iot.example${path}`, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            cookie: "__Host-session=opaque-session",
          },
          body: "{}",
        }),
      );
    // oxlint-disable-next-line one-var -- Revoke success is independent of the prior grant operation.
    const revoke = await adminMutation(
      "/api/users/00000000-0000-4000-8000-000000000001/nodes/node-1/permission/revoke",
    );
    expect(revoke.status).toBe(200);
    expect(await revoke.json()).toEqual({ status: "ok" });
    // oxlint-disable-next-line one-var -- Disable is an independent mutation response assertion.
    const disable = await adminMutation("/api/users/00000000-0000-4000-8000-000000000001/disable");
    expect(disable.status).toBe(200);
    expect(await disable.json()).toEqual({ status: "ok" });
    revokeMissingGrant = true;
    expect(
      (
        await adminMutation(
          "/api/users/00000000-0000-4000-8000-000000000001/nodes/node-1/permission/revoke",
        )
      ).status,
    ).toBe(404);
    revokeMissingGrant = false;
    disableMissingUser = true;
    expect(
      (await adminMutation("/api/users/00000000-0000-4000-8000-000000000001/disable")).status,
    ).toBe(404);
    disableMissingUser = false;
    // oxlint-disable-next-line one-var -- Exercise the admin routes with distinct native request headers.
    const nativeAdmin = (headers: Record<string, string>) =>
      app.handle(
        new Request("https://iot.example/api/users", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ username: "native-user", password: "long-enough-user-password" }),
        }),
      );
    expect((await nativeAdmin({ authorization: `Bearer ${"s".repeat(43)}` })).status).toBe(200);
    expect(
      (
        await nativeAdmin({
          authorization: `Bearer ${"s".repeat(43)}`,
          origin: "https://iot.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await nativeAdmin({
          authorization: `Bearer ${"s".repeat(43)}`,
          cookie: "__Host-session=opaque-session",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await adminMutation(
          "/api/users/00000000-0000-4000-8000-000000000001/disable",
          "https://evil.example",
        )
      ).status,
    ).toBe(403);

    currentUser = { id: "u2", username: "user", role: "user" };
    // oxlint-disable-next-line one-var -- Non-admin request is a separate authorization assertion.
    const denied = await app.handle(
      new Request("https://iot.example/api/users", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
          cookie: "__Host-session=opaque-session",
        },
        body: JSON.stringify({ username: "another-user", password: "long-enough-user-password" }),
      }),
    );
    expect(denied.status).toBe(403);
    expect(
      (
        await adminMutation(
          "/api/users/00000000-0000-4000-8000-000000000001/nodes/node-1/permission/revoke",
        )
      ).status,
    ).toBe(403);
    expect(
      (await adminMutation("/api/users/00000000-0000-4000-8000-000000000001/disable")).status,
    ).toBe(403);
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
    expect(invalid.headers.get("set-cookie")).toBeNull();
    currentUser = null;
    expect((await app.handle(new Request("https://iot.example/api/auth/me"))).status).toBe(401);
  });

  test("lists users only for authenticated admin via cookie or native bearer", async () => {
    currentUser = null;
    expect((await app.handle(new Request("https://iot.example/api/users"))).status).toBe(401);

    currentUser = { id: "user-1", username: "operator", role: "user" };
    expect(
      (
        await app.handle(
          new Request("https://iot.example/api/users", {
            headers: { authorization: `Bearer ${"s".repeat(43)}` },
          }),
        )
      ).status,
    ).toBe(403);

    currentUser = { id: "admin-1", username: "admin", role: "admin" };
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const allowed = await app.handle(
      new Request("https://iot.example/api/users", {
        headers: { authorization: `Bearer ${"s".repeat(43)}` },
      }),
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({
      items: [
        {
          id: "u1",
          username: "operator",
          isActive: true,
          createdAt: "2026-12-08T10:00:00.000Z",
          permissions: [{ nodeId: "kho_A_01", permission: "write" }],
        },
      ],
    });
  });
});
