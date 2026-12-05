import { Elysia, t } from "elysia";
import { nodesCookie, nodesPolicy } from "./constants.ts";
import { NodesService, decodeReadingCursor } from "./service.ts";
import { toReadingDto } from "./dto/readings.ts";
import type { AuthService } from "../auth/service.ts";

const utcIso = (value: string) => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    return false;
  const date = new Date(value);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 19) === value.slice(0, 19)
  );
};

export const nodesRoutes = (
  nodes: NodesService,
  auth: AuthService,
  secure: boolean,
) => {
  const cookieName = secure ? nodesCookie.production : nodesCookie.development;
  const cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) });
  return new Elysia({ name: "node-readings-routes" })
    .onBeforeHandle(async ({ cookie: cookies, set }) => {
      let user;
      try {
        const session = (
          cookies as Record<string, { value?: string } | undefined>
        )[cookieName];
        user = await auth.current(session?.value);
      } catch {
        set.status = 500;
        return { error: "internal_error" };
      }
      if (!user) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      if (user.role !== "admin") {
        set.status = 403;
        return { error: "forbidden" };
      }
    })
    .onError(({ code, set }) => {
      if (code === "VALIDATION") {
        set.status = 400;
        return { error: "invalid_request" };
      }
      set.status = 500;
      return { error: "internal_error" };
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
      async ({ params, set }) => {
        const reading = await nodes.latest(params.id);
        if (!reading) {
          set.status = 404;
          return { error: "not_found" };
        }
        return { item: toReadingDto(reading) };
      },
      {
        params: t.Object({ id: t.String({ minLength: 1, maxLength: 128 }) }),
        cookie,
      },
    )
    .get(
      "/api/nodes/:id/readings",
      async ({ params, query, set }) => {
        if (!utcIso(query.from) || !utcIso(query.to)) {
          set.status = 400;
          return { error: "invalid_request" };
        }
        const from = new Date(query.from);
        const to = new Date(query.to);
        if (from >= to) {
          set.status = 400;
          return { error: "invalid_request" };
        }
        const limit =
          query.limit === undefined
            ? nodesPolicy.defaultLimit
            : Number(query.limit);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > nodesPolicy.maxLimit
        ) {
          set.status = 400;
          return { error: "invalid_request" };
        }
        const cursor = decodeReadingCursor(query.cursor, params.id, from, to);
        if (cursor === null) {
          set.status = 400;
          return { error: "invalid_cursor" };
        }
        if (!(await nodes.exists(params.id))) {
          set.status = 404;
          return { error: "not_found" };
        }
        return nodes.history(params.id, from, to, limit, cursor);
      },
      {
        params: t.Object({ id: t.String({ minLength: 1, maxLength: 128 }) }),
        query: t.Object({
          from: t.String({ minLength: 1 }),
          to: t.String({ minLength: 1 }),
          limit: t.Optional(t.String({ pattern: "^[0-9]+$" })),
          cursor: t.Optional(t.String({ minLength: 1, maxLength: 2048 })),
        }),
        cookie,
      },
    );
};
