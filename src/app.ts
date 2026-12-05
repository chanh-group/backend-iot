import { Elysia } from "elysia";
import { createLogger } from "./infrastructure/logging/logger.ts";
import { authRoutes } from "./modules/auth/handle.ts";
import type { AuthService } from "./modules/auth/service.ts";
import { nodesRoutes } from "./modules/nodes/handle.ts";
import type { NodesService } from "./modules/nodes/service.ts";

type Logger = ReturnType<typeof createLogger>;

function withRequestLogging(app: Elysia, logger: Logger) {
  const startedAt = new WeakMap<Request, number>();
  return app
    .onRequest(({ request, set }) => {
      startedAt.set(request, performance.now());
      set.headers["X-Request-Id"] = crypto.randomUUID();
    })
    .onAfterResponse(({ request, route, set }) => {
      const start = startedAt.get(request);
      if (start === undefined) return;
      logger.info(
        {
          event: "http.request.completed",
          requestId: set.headers["X-Request-Id"],
          method: request.method,
          route: route || "unmatched",
          statusCode: set.status ?? 200,
          durationMs: Math.max(0, performance.now() - start),
        },
        "HTTP request completed",
      );
      startedAt.delete(request);
    });
}

const defaultLogger = createLogger({
  environment: "development",
  logLevel: "info",
});

export function createApp(
  auth: AuthService,
  nodes: NodesService,
  origin: string,
  secure: boolean,
  logger: Logger = defaultLogger,
) {
  return withRequestLogging(new Elysia(), logger)
    .get("/api/health", () => ({ status: "ok" }))
    .use(authRoutes(auth, origin, secure))
    .use(nodesRoutes(nodes, auth, secure));
}

export const app = withRequestLogging(new Elysia(), defaultLogger).get(
  "/api/health",
  () => ({ status: "ok" }),
);
