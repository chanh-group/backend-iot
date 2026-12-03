import { Elysia, t } from "elysia";
import { authCookie, authPolicy } from "./constants.ts";
import type { AuthService } from "./service.ts";

export const authRoutes = (
  auth: AuthService,
  origin: string,
  secure: boolean,
) => {
  const cookieName = secure
    ? ("__Host-session" as const)
    : ("session" as const);
  const options = { ...authCookie, secure };
  const cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) }, options);
  const rejectCrossSite = (request: Request) =>
    request.headers.get("origin") !== origin ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/json";
  return new Elysia({ name: "auth-routes" })
    .onError(({ code, set }) => {
      if (code === "VALIDATION") {
        set.status = 400;
        return { error: "invalid_request" };
      }
      set.status = 500;
      return { error: "internal_error" };
    })
    .post(
      "/api/auth/login",
      async ({ body, cookie, request, server, set }) => {
        if (rejectCrossSite(request)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const ip = server?.requestIP(request)?.address;
        if (!ip) {
          set.status = 503;
          return { error: "login_unavailable" };
        }
        const result = await auth.login(body.username, body.password, ip);
        if (result.kind === "limited") {
          set.status = 429;
          return { error: "too_many_attempts" };
        }
        if (result.kind === "invalid") {
          set.status = 401;
          return { error: "invalid_credentials" };
        }
        await auth.logout(cookie[cookieName]?.value);
        cookie[cookieName]!.set({
          ...options,
          value: result.token,
          maxAge: authPolicy.sessionSeconds,
        });
        return { user: result.user };
      },
      {
        body: t.Object({
          username: t.String({ minLength: 1, maxLength: 128 }),
          password: t.String({ minLength: 1, maxLength: 256 }),
        }),
        cookie,
      },
    )
    .get(
      "/api/auth/me",
      async ({ cookie, set }) => {
        const user = await auth.current(cookie[cookieName]?.value);
        if (!user) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return { user };
      },
      { cookie },
    )
    .post(
      "/api/auth/logout",
      async ({ cookie, request, set }) => {
        if (rejectCrossSite(request)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        await auth.logout(cookie[cookieName]?.value);
        cookie[cookieName]!.set({ ...options, value: "", maxAge: 0 });
        return { status: "ok" };
      },
      { body: t.Object({}), cookie },
    );
};
