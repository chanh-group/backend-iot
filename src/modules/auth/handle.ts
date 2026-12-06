import { Elysia, t } from "elysia";
import { AuthConstants } from "./constants.ts";
import { AuthRequestDto } from "./dto/request.ts";
import { AuthResponseDto } from "./dto/response.ts";
import type { AuthService } from "./service.ts";

export const authRoutes = (auth: AuthService, origin: string, secure: boolean) => {
  const cookieName = secure
      ? AuthConstants.cookieName.production
      : AuthConstants.cookieName.development,
    options = { ...AuthConstants.cookie, secure },
    cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) }, options),
    rejectCrossSite = (request: Request) =>
      request.headers.get("origin") !== origin ||
      request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json";
  return new Elysia({ name: "auth-routes" })
    .onError(({ code, status }) => {
      if (code === "VALIDATION") {
        return status(400, { error: "invalid_request" });
      }
      return status(500, { error: "internal_error" });
    })
    .post(
      "/api/auth/login",
      async ({ body, cookie, request, server, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        const ip = server?.requestIP(request)?.address;
        if (!ip) {
          return status(503, { error: "login_unavailable" });
        }
        // oxlint-disable-next-line one-var -- Login result is awaited after request validation and IP extraction.
        const result = await auth.login(body.username, body.password, ip);
        if (result.kind === "limited") {
          return status(429, { error: "too_many_attempts" });
        }
        if (result.kind === "invalid") {
          return status(401, { error: "invalid_credentials" });
        }
        await auth.logout(cookie[cookieName]?.value);
        // oxlint-disable-next-line one-var -- Cookie lookup stays sequenced after invalidating the prior session.
        const sessionCookie = cookie[cookieName];
        if (!sessionCookie) {
          throw new Error("Session cookie is unavailable");
        }
        sessionCookie.set({
          ...options,
          value: result.token,
          maxAge: AuthConstants.policy.sessionSeconds,
        });
        return { user: result.user };
      },
      {
        body: AuthRequestDto.Login,
        cookie,
        response: {
          200: AuthResponseDto.Login,
          400: AuthResponseDto.Error,
          401: AuthResponseDto.Error,
          403: AuthResponseDto.Error,
          429: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
          503: AuthResponseDto.Error,
        },
      },
    )
    .post(
      "/api/users",
      async ({ body, cookie, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        const actor = await auth.current(cookie[cookieName]?.value);
        if (!actor) {
          return status(401, { error: "unauthorized" });
        }
        // oxlint-disable-next-line one-var -- Creation result follows authentication/authorization checks.
        const result = await auth.createUser(actor, body.username, body.password);
        if (result.kind === "forbidden") {
          return status(403, { error: "forbidden" });
        }
        if (result.kind === "conflict") {
          return status(409, { error: "username_unavailable" });
        }
        if (result.kind !== "created") {
          return status(result.kind === "invalid" ? 400 : 503, {
            error: result.kind === "invalid" ? "invalid_request" : "user_creation_unavailable",
          });
        }
        return { user: result.user };
      },
      {
        body: AuthRequestDto.CreateUser,
        cookie,
        response: {
          200: AuthResponseDto.CreateUser,
          400: AuthResponseDto.Error,
          401: AuthResponseDto.Error,
          403: AuthResponseDto.Error,
          409: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
          503: AuthResponseDto.Error,
        },
      },
    )
    .post(
      "/api/users/:userId/nodes/:nodeId/permission",
      async ({ body, cookie, params, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        const actor = await auth.current(cookie[cookieName]?.value);
        if (!actor) {
          return status(401, { error: "unauthorized" });
        }
        // oxlint-disable-next-line one-var -- Grant result follows authentication/authorization checks.
        const result = await auth.grantNodePermission(actor, {
          userId: params.userId,
          nodeId: params.nodeId,
          permission: body.permission,
        });
        if (result.kind === "forbidden") {
          return status(403, { error: "forbidden" });
        }
        if (result.kind === "invalid") {
          return status(400, { error: "invalid_request" });
        }
        if (result.kind === "not_found") {
          return status(404, { error: "not_found" });
        }
        if (result.kind === "unavailable") {
          return status(503, { error: "permission_unavailable" });
        }
        return { status: "ok" as const };
      },
      {
        params: t.Object({
          userId: t.String({ format: "uuid" }),
          nodeId: t.String({ minLength: 1, maxLength: 128 }),
        }),
        body: AuthRequestDto.GrantNodePermission,
        cookie,
        response: {
          200: AuthResponseDto.GrantNodePermission,
          400: AuthResponseDto.Error,
          401: AuthResponseDto.Error,
          403: AuthResponseDto.Error,
          404: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
          503: AuthResponseDto.Error,
        },
      },
    )
    .post(
      "/api/users/:userId/nodes/:nodeId/permission/revoke",
      async ({ cookie, params, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        const actor = await auth.current(cookie[cookieName]?.value);
        if (!actor) {
          return status(401, { error: "unauthorized" });
        }
        // oxlint-disable-next-line one-var -- Revocation follows session and CSRF checks.
        const result = await auth.revokeNodePermission(actor, params.userId, params.nodeId);
        if (result.kind === "forbidden") {
          return status(403, { error: "forbidden" });
        }
        if (result.kind === "not_found") {
          return status(404, { error: "not_found" });
        }
        if (result.kind === "invalid") {
          return status(400, { error: "invalid_request" });
        }
        if (result.kind === "unavailable") {
          return status(503, { error: "grant_revoke_unavailable" });
        }
        return { status: "ok" as const };
      },
      {
        params: t.Object({
          userId: t.String({ format: "uuid" }),
          nodeId: t.String({ minLength: 1, maxLength: 128 }),
        }),
        body: AuthRequestDto.Logout,
        cookie,
        response: {
          200: AuthResponseDto.MutationOk,
          400: AuthResponseDto.Error,
          401: AuthResponseDto.Error,
          403: AuthResponseDto.Error,
          404: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
          503: AuthResponseDto.Error,
        },
      },
    )
    .post(
      "/api/users/:userId/disable",
      async ({ cookie, params, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        const actor = await auth.current(cookie[cookieName]?.value);
        if (!actor) {
          return status(401, { error: "unauthorized" });
        }
        // oxlint-disable-next-line one-var -- Disable follows session and CSRF checks.
        const result = await auth.disableUser(actor, params.userId);
        if (result.kind === "forbidden") {
          return status(403, { error: "forbidden" });
        }
        if (result.kind === "not_found") {
          return status(404, { error: "not_found" });
        }
        if (result.kind === "invalid") {
          return status(400, { error: "invalid_request" });
        }
        if (result.kind === "unavailable") {
          return status(503, { error: "user_disable_unavailable" });
        }
        return { status: "ok" as const };
      },
      {
        params: t.Object({ userId: t.String({ format: "uuid" }) }),
        body: AuthRequestDto.Logout,
        cookie,
        response: {
          200: AuthResponseDto.MutationOk,
          400: AuthResponseDto.Error,
          401: AuthResponseDto.Error,
          403: AuthResponseDto.Error,
          404: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
          503: AuthResponseDto.Error,
        },
      },
    )
    .get(
      "/api/auth/me",
      async ({ cookie, status }) => {
        const user = await auth.current(cookie[cookieName]?.value);
        if (!user) {
          return status(401, { error: "unauthorized" });
        }
        return { user };
      },
      {
        cookie,
        response: {
          200: AuthResponseDto.Me,
          401: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
        },
      },
    )
    .post(
      "/api/auth/logout",
      async ({ cookie, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        await auth.logout(cookie[cookieName]?.value);
        const sessionCookie = cookie[cookieName];
        if (!sessionCookie) {
          throw new Error("Session cookie is unavailable");
        }
        sessionCookie.set({ ...options, value: "", maxAge: 0 });
        return { status: "ok" as const };
      },
      {
        body: AuthRequestDto.Logout,
        cookie,
        response: {
          200: AuthResponseDto.Logout,
          400: AuthResponseDto.Error,
          403: AuthResponseDto.Error,
          500: AuthResponseDto.Error,
        },
      },
    );
};
