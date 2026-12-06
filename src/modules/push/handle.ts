import { Elysia, t } from "elysia";
import { authenticateHttpRequest, allowsHttpMutation } from "../auth/http.ts";
import type { AuthService } from "../auth/service.ts";
import type { PushService } from "./service.ts";

const DeviceRegistration = t.Object({
  device_id: t.String({ minLength: 1, maxLength: 128 }),
  token: t.String({ minLength: 1, maxLength: 4096 }),
});
// oxlint-disable-next-line one-var -- Keep each route schema named for its endpoint boundary.
const DeviceId = t.Object({ device_id: t.String({ minLength: 1, maxLength: 128 }) });
// oxlint-disable-next-line one-var -- Keep the shared error schema distinct from request schemas.
const ErrorResponse = t.Object({ error: t.String() });

// oxlint-disable-next-line one-var -- Route composition is the public factory for this module.
export const pushRoutes = (push: PushService, auth: AuthService) =>
  new Elysia({ name: "push-registration-routes" })
    .derive(async ({ request }) => ({
      pushAuthentication: await authenticateHttpRequest(request, undefined, (token) =>
        auth.current(token),
      ),
      pushBearerToken: /^Bearer (?<token>[A-Za-z0-9_-]{43})$/.exec(
        request.headers.get("authorization") ?? "",
      )?.groups?.token,
    }))
    .onError(({ code, status }) =>
      code === "VALIDATION"
        ? status(400, { error: "invalid_request" })
        : status(500, { error: "internal_error" }),
    )
    .post(
      "/api/push/devices",
      async ({ body, request, pushAuthentication, pushBearerToken, status }) => {
        if (pushAuthentication.kind === "rejected" || !allowsHttpMutation(request, "bearer", "")) {
          return status(403, { error: "forbidden" });
        }
        if (
          pushAuthentication.kind !== "authenticated" ||
          pushAuthentication.mode !== "bearer" ||
          !pushBearerToken
        ) {
          return status(401, { error: "unauthorized" });
        }
        const result = await push.register(pushBearerToken, pushAuthentication.actor, {
          deviceId: body.device_id,
          fcmToken: body.token,
        });
        if (result.kind === "invalid") {
          return status(400, { error: "invalid_request" });
        }
        if (result.kind === "unauthorized") {
          return status(401, { error: "unauthorized" });
        }
        return { status: "registered" as const };
      },
      {
        body: DeviceRegistration,
        response: {
          200: t.Object({ status: t.Literal("registered") }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          500: ErrorResponse,
        },
      },
    )
    .delete(
      "/api/push/devices/:device_id",
      async ({ params, request, pushAuthentication, pushBearerToken, status }) => {
        if (pushAuthentication.kind === "rejected" || !allowsHttpMutation(request, "bearer", "")) {
          return status(403, { error: "forbidden" });
        }
        if (
          pushAuthentication.kind !== "authenticated" ||
          pushAuthentication.mode !== "bearer" ||
          !pushBearerToken
        ) {
          return status(401, { error: "unauthorized" });
        }
        const result = await push.unregister(
          pushBearerToken,
          pushAuthentication.actor,
          params.device_id,
        );
        if (result.kind === "invalid") {
          return status(400, { error: "invalid_request" });
        }
        if (result.kind === "unauthorized") {
          return status(401, { error: "unauthorized" });
        }
        return { status: "unregistered" as const };
      },
      {
        params: DeviceId,
        response: {
          200: t.Object({ status: t.Literal("unregistered") }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          500: ErrorResponse,
        },
      },
    );
