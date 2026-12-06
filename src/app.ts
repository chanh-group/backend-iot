import { Elysia } from "elysia";
import { createLogger } from "./infrastructure/logging/logger.ts";
import { authRoutes } from "./modules/auth/handle.ts";
import type { AuthService } from "./modules/auth/service.ts";
import { nodesRoutes } from "./modules/nodes/handle.ts";
import type { NodesService } from "./modules/nodes/service.ts";
import { alertsRoutes } from "./modules/alerts/handle.ts";
import type { AlertsService } from "./modules/alerts/service.ts";
import type { createRealtimeAdapter } from "./modules/realtime/handle.ts";
import { pushRoutes } from "./modules/push/handle.ts";
import type { PushService } from "./modules/push/service.ts";
import { commandsRoutes } from "./modules/commands/handle.ts";
import type { CommandsService } from "./modules/commands/service.ts";

type Logger = ReturnType<typeof createLogger>;

const withRequestLogging = (app: Elysia, logger: Logger) => {
  const startedAt = new WeakMap<Request, number>();
  return app
    .onRequest(({ request, set }) => {
      startedAt.set(request, performance.now());
      set.headers["X-Request-Id"] = crypto.randomUUID();
      const path = new URL(request.url).pathname;
      if (path.startsWith("/api/") && path !== "/api/health") {
        set.headers["Cache-Control"] = "no-store";
      }
    })
    .onAfterResponse(({ request, route, set }) => {
      const start = startedAt.get(request);
      if (start === undefined) {
        return;
      }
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
};

// oxlint-disable-next-line one-var -- The app default logger is a standalone module-level singleton.
const defaultLogger = createLogger({
  environment: "development",
  logLevel: "info",
});

// oxlint-disable-next-line one-var, max-params -- Oxfmt's const-arrow output triggers one-var; keep this public factory separate, with explicit dependencies.
export const createApp = (
  auth: AuthService,
  nodes: NodesService,
  origin: string,
  secure: boolean,
  logger: Logger = defaultLogger,
  alerts?: AlertsService,
  realtimeRoutes?: ReturnType<typeof createRealtimeAdapter>["routes"],
  push?: PushService,
  commands?: CommandsService,
) =>
  withRequestLogging(new Elysia(), logger)
    .get("/api/health", () => ({ status: "ok" }))
    .use(authRoutes(auth, origin, secure))
    .use(nodesRoutes(nodes, auth, origin, secure))
    .use(alerts ? alertsRoutes(alerts, auth, { origin, secure }) : new Elysia())
    .use(realtimeRoutes ?? new Elysia())
    .use(push ? pushRoutes(push, auth) : new Elysia())
    .use(commands ? commandsRoutes(commands, auth, nodes, { origin, secure }) : new Elysia());

// oxlint-disable-next-line one-var -- This exported health-only app is intentionally distinct from createApp.
export const app = withRequestLogging(new Elysia(), defaultLogger).get("/api/health", () => ({
  status: "ok",
}));
