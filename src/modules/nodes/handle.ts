import { Elysia, t } from "elysia";
import { NodesConstants } from "./constants.ts";
import { decodeReadingCursor, type NodesService } from "./service.ts";
import { NodesRequestDto } from "./dto/request.ts";
import { NodesResponseDto } from "./dto/response.ts";
import { toReadingDto } from "./dto/readings.ts";
import { AuthConstants } from "../auth/constants.ts";
import type { AuthService } from "../auth/service.ts";

// oxlint-disable-next-line max-params -- Keep route factory dependencies explicit like other feature routes.
export const nodesRoutes = (
  nodes: NodesService,
  auth: AuthService,
  origin: string,
  secure: boolean,
) => {
  const cookieName = secure
      ? AuthConstants.cookieName.production
      : AuthConstants.cookieName.development,
    cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) });
  // oxlint-disable-next-line one-var -- Keep request boundary validation separate from cookie configuration.
  const rejectCrossSite = (request: Request) =>
    request.headers.get("origin") !== origin ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json";
  return new Elysia({ name: "node-routes" })
    .onBeforeHandle(async ({ cookie: cookies, status }) => {
      let user;
      try {
        const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName];
        user = await auth.current(session?.value);
      } catch {
        return status(500, { error: "internal_error" });
      }
      if (!user) {
        return status(401, { error: "unauthorized" });
      }
    })
    .onError(({ code, error, status }) => {
      if (
        code === "VALIDATION" ||
        (code === "UNKNOWN" && error instanceof NodesRequestDto.InvalidUtcDateTime)
      ) {
        return status(400, { error: "invalid_request" });
      }
      return status(500, { error: "internal_error" });
    })
    .post(
      "/api/nodes",
      async ({ body, cookie: cookies, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName],
          user = await auth.current(session?.value);
        if (!user) {
          return status(401, { error: "unauthorized" });
        }
        if (user.role !== "admin") {
          return status(403, { error: "forbidden" });
        }
        // oxlint-disable-next-line one-var -- Node creation follows its authentication and CSRF checks.
        const result = await nodes.create({
          nodeId: body.nodeId,
          name: body.name ?? null,
          location: body.location ?? null,
        });
        if (result.kind === "conflict") {
          return status(409, { error: "conflict" });
        }
        return status(201, {
          item: {
            ...result.node,
            lastSeenAt: result.node.lastSeenAt?.toISOString() ?? null,
          },
        });
      },
      {
        body: NodesRequestDto.CreateNode,
        cookie,
        response: {
          201: t.Object({ item: NodesResponseDto.Node }),
          400: NodesResponseDto.Error,
          401: NodesResponseDto.Error,
          403: NodesResponseDto.Error,
          409: NodesResponseDto.Error,
          500: NodesResponseDto.Error,
        },
      },
    )
    .patch(
      "/api/nodes/:id",
      async ({ body, cookie: cookies, params, request, status }) => {
        if (rejectCrossSite(request)) {
          return status(403, { error: "forbidden" });
        }
        if (Object.keys(body).length === 0) {
          return status(400, { error: "invalid_request" });
        }
        const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName],
          user = await auth.current(session?.value);
        if (!user) {
          return status(401, { error: "unauthorized" });
        }
        if (user.role !== "admin") {
          return status(403, { error: "forbidden" });
        }
        // oxlint-disable-next-line one-var -- Update follows its authentication and CSRF checks.
        const result = await nodes.update(params.id, body);
        if (result.kind === "not_found") {
          return status(404, { error: "not_found" });
        }
        return {
          item: {
            ...result.node,
            lastSeenAt: result.node.lastSeenAt?.toISOString() ?? null,
          },
        };
      },
      {
        params: NodesRequestDto.NodeParams,
        body: NodesRequestDto.UpdateNode,
        cookie,
        response: {
          200: t.Object({ item: NodesResponseDto.Node }),
          400: NodesResponseDto.Error,
          401: NodesResponseDto.Error,
          403: NodesResponseDto.Error,
          404: NodesResponseDto.Error,
          500: NodesResponseDto.Error,
        },
      },
    )
    .get(
      "/api/nodes",
      async ({ cookie: cookies }) => {
        const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName],
          user = await auth.current(session?.value),
          listedNodes = await nodes.list(),
          visibleNodes = user
            ? await Promise.all(
                listedNodes.map(async (node) =>
                  (await auth.hasNodePermission(user, node.nodeId, "read")) ? node : null,
                ),
              )
            : [];
        return {
          items: visibleNodes
            .filter((node) => node !== null)
            .map((node) => ({
              ...node,
              latest: node.latest ? toReadingDto(node.latest) : null,
            })),
        };
      },
      { cookie },
    )
    .get(
      "/api/nodes/:id/latest",
      async ({ cookie: cookies, params, status }) => {
        const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName],
          user = await auth.current(session?.value);
        if (!user || !(await auth.hasNodePermission(user, params.id, "read"))) {
          return status(404, { error: "not_found" });
        }
        // oxlint-disable-next-line one-var -- The reading is fetched only after node permission succeeds.
        const reading = await nodes.latest(params.id);
        if (!reading) {
          return status(404, { error: "not_found" });
        }
        return { item: toReadingDto(reading) };
      },
      {
        params: NodesRequestDto.NodeParams,
        cookie,
        response: {
          200: t.Object({ item: NodesResponseDto.Reading }),
          404: NodesResponseDto.Error,
        },
      },
    )
    .get(
      "/api/nodes/:id/readings",
      async ({ cookie: cookies, params, query, status }) => {
        const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName],
          user = await auth.current(session?.value);
        if (!user || !(await auth.hasNodePermission(user, params.id, "read"))) {
          return status(404, { error: "not_found" });
        }
        // oxlint-disable-next-line one-var -- Query bounds are extracted before limit coercion and validation.
        const { from, to } = query,
          limit =
            query.limit === undefined ? NodesConstants.policy.defaultLimit : Number(query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > NodesConstants.policy.maxLimit) {
          return status(400, { error: "invalid_request" });
        }
        // oxlint-disable-next-line one-var -- Cursor decoding follows range parsing and limit validation.
        const cursor = decodeReadingCursor(query.cursor, params.id, from, to);
        if (cursor === null) {
          return status(400, { error: "invalid_cursor" });
        }
        if (!(await nodes.exists(params.id))) {
          return status(404, { error: "not_found" });
        }
        return nodes.history(params.id, from, to, limit, cursor);
      },
      {
        params: NodesRequestDto.NodeParams,
        query: NodesRequestDto.ReadingsQuery,
        beforeHandle({ query, status }) {
          if (query.from >= query.to) {
            return status(400, { error: "invalid_request" });
          }
        },
        cookie,
        response: {
          200: NodesResponseDto.ReadingsPage,
          400: NodesResponseDto.Error,
          404: NodesResponseDto.Error,
        },
      },
    );
};
