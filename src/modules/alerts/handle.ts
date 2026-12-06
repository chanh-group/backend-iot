import { Elysia, t } from "elysia";
import { AlertsConstants } from "./constants.ts";
import { AlertsRequestDto } from "./dto/request.ts";
import { AlertsResponseDto } from "./dto/response.ts";
import { decodeAlertCursor, type AlertsService } from "./service.ts";
import { AuthConstants } from "../auth/constants.ts";
import { allowsHttpMutation, authenticateHttpRequest } from "../auth/http.ts";
import type { AuthService } from "../auth/service.ts";
import type { Alert } from "./repository.ts";

const toAlertDto = (alert: Alert & { cursorCreatedAt?: string }) => ({
  id: alert.id,
  node_id: alert.nodeId,
  type: alert.type,
  value: alert.value,
  status: alert.status,
  created_at: alert.cursorCreatedAt ?? alert.createdAt.toISOString(),
  acknowledged_at: alert.acknowledgedAt?.toISOString() ?? null,
  acknowledged_by: alert.acknowledgedBy ?? alert.acknowledgedByUserId ?? null,
  resolved_at: alert.resolvedAt?.toISOString() ?? null,
});

// oxlint-disable-next-line one-var -- Export the route factory separately from its helper.
export const alertsRoutes = (
  alerts: AlertsService,
  auth: AuthService,
  options: { origin: string; secure: boolean },
) => {
  const cookieName = options.secure
      ? AuthConstants.cookieName.production
      : AuthConstants.cookieName.development,
    cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) });
  return new Elysia({ name: "alerts-routes" })
    .derive(async ({ cookie: cookies, request }) => {
      const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName];
      return {
        alertsAuthentication: await authenticateHttpRequest(request, session?.value, (token) =>
          auth.current(token),
        ),
      };
    })
    .onBeforeHandle(({ alertsAuthentication, status }) => {
      if (alertsAuthentication.kind === "rejected") {
        return status(403, { error: "forbidden" });
      }
      if (alertsAuthentication.kind !== "authenticated") {
        return status(401, { error: "unauthorized" });
      }
    })
    .onError(({ code, error, status }) => {
      if (
        code === "VALIDATION" ||
        (code === "UNKNOWN" && error instanceof AlertsRequestDto.InvalidUtcDateTime)
      ) {
        return status(400, { error: "invalid_request" });
      }
      return status(500, { error: "internal_error" });
    })
    .get(
      "/api/alerts",
      async ({ alertsAuthentication, query, status }) => {
        if (alertsAuthentication.kind !== "authenticated") {
          return status(401, { error: "unauthorized" });
        }
        const alertsUser = alertsAuthentication.actor;
        // oxlint-disable-next-line one-var -- Pagination validation and filter normalization are independent inputs.
        const limit =
            query.limit === undefined ? AlertsConstants.policy.defaultLimit : Number(query.limit),
          filters = {
            ...(query.node_id ? { nodeId: query.node_id } : {}),
            ...(query.status ? { status: query.status } : {}),
            ...(query.from ? { from: query.from } : {}),
            ...(query.to ? { to: query.to } : {}),
          };
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > AlertsConstants.policy.maxLimit ||
          (filters.from && filters.to && filters.from >= filters.to)
        ) {
          return status(400, { error: "invalid_request" });
        }
        // oxlint-disable-next-line one-var -- Cursor validation follows range and limit validation.
        const cursor = decodeAlertCursor(query.cursor, filters);
        if (cursor === null) {
          return status(400, { error: "invalid_cursor" });
        }
        // oxlint-disable-next-line one-var -- Materialize the validated page before its public DTO mapping.
        const page = await alerts.list(filters, limit, { cursor, actor: alertsUser });
        return { items: page.items.map(toAlertDto), next_cursor: page.next_cursor };
      },
      {
        query: AlertsRequestDto.ListQuery,
        cookie,
        response: {
          200: AlertsResponseDto.List,
          400: AlertsResponseDto.Error,
          401: AlertsResponseDto.Error,
          403: AlertsResponseDto.Error,
          500: AlertsResponseDto.Error,
        },
      },
    )
    .patch(
      "/api/alerts/:id/ack",
      async ({ alertsAuthentication, params, request, status }) => {
        if (alertsAuthentication.kind !== "authenticated") {
          return status(401, { error: "unauthorized" });
        }
        if (!allowsHttpMutation(request, alertsAuthentication.mode, options.origin)) {
          return status(403, { error: "forbidden" });
        }
        const result = await alerts.acknowledge(params.id, alertsAuthentication.actor);
        if (result.kind === "missing") {
          return status(404, { error: "not_found" });
        }
        if (result.kind === "resolved") {
          return status(409, { error: "conflict" });
        }
        return toAlertDto(result.alert);
      },
      {
        params: AlertsRequestDto.AlertParams,
        cookie,
        response: {
          200: AlertsResponseDto.Alert,
          400: AlertsResponseDto.Error,
          401: AlertsResponseDto.Error,
          403: AlertsResponseDto.Error,
          404: AlertsResponseDto.Error,
          409: AlertsResponseDto.Error,
          500: AlertsResponseDto.Error,
        },
      },
    );
};
