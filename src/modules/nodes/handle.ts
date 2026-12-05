import { Elysia, t } from "elysia";
import { NodesConstants } from "./constants.ts";
import { decodeReadingCursor, type NodesService } from "./service.ts";
import { NodesRequestDto } from "./dto/request.ts";
import { NodesResponseDto } from "./dto/response.ts";
import { toReadingDto } from "./dto/readings.ts";
import { AuthConstants } from "../auth/constants.ts";
import type { AuthService } from "../auth/service.ts";

export const nodesRoutes = (nodes: NodesService, auth: AuthService, secure: boolean) => {
  const cookieName = secure
      ? AuthConstants.cookieName.production
      : AuthConstants.cookieName.development,
    cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) });
  return new Elysia({ name: "node-readings-routes" })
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
      if (user.role !== "admin") {
        return status(403, { error: "forbidden" });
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
    .get(
      "/api/nodes",
      async () => ({
        items: (await nodes.list()).map((node) => ({
          ...node,
          latest: node.latest ? toReadingDto(node.latest) : null,
        })),
      }),
      { cookie },
    )
    .get(
      "/api/nodes/:id/latest",
      async ({ params, status }) => {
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
      async ({ params, query, status }) => {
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
