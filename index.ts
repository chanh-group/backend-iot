import { createTelemetryStore } from "./src/infrastructure/db/telemetry-store.ts";
import { createDbClient } from "./src/infrastructure/db/client.ts";
import { isDatabaseSchemaReady } from "./src/infrastructure/db/schema-readiness.ts";
import { connectTelemetryMqtt } from "./src/infrastructure/mqtt/telemetry-client.ts";
import { createLogger } from "./src/infrastructure/logging/logger.ts";
import { loadConfig } from "./src/config.ts";
import { createIngestReading } from "./src/modules/readings/ingest-reading.ts";
import { createApp } from "./src/app.ts";
import { createAuthServiceForDatabase } from "./src/modules/auth/service.ts";
import { PgNodesRepository } from "./src/modules/nodes/pg.ts";
import { NodesService } from "./src/modules/nodes/service.ts";
import { AlertsService } from "./src/modules/alerts/service.ts";
import { PgAlertsRepository } from "./src/modules/alerts/pg.ts";
import { createRealtimeAdapter } from "./src/modules/realtime/handle.ts";
import { toRealtimeEvent } from "./src/modules/realtime/mapping.ts";
import {
  createPushServiceForDatabase,
  createPushWorkerForDatabase,
} from "./src/modules/push/create.ts";
import { createFcmAccessTokenProvider } from "./src/infrastructure/fcm/google-auth.ts";
import { connectCommandMqtt } from "./src/infrastructure/mqtt/command-client.ts";
import { PgCommandsRepository } from "./src/modules/commands/pg.ts";
import { CommandsService } from "./src/modules/commands/service.ts";

const start = async () => {
  const config = loadConfig(),
    logger = createLogger(config),
    database = createDbClient(config.databaseUrl);
  let mqtt: ReturnType<typeof connectTelemetryMqtt> | undefined,
    commandMqtt: ReturnType<typeof connectCommandMqtt> | undefined,
    commandsService: CommandsService | undefined,
    server: ReturnType<ReturnType<typeof createApp>["listen"]> | undefined,
    pushWorkerController: AbortController | undefined,
    pushWorkerTask: Promise<void> | undefined,
    stopping: Promise<void> | undefined;

  // oxlint-disable-next-line one-var -- Shutdown closure is initialized after resource state and captures it.
  const close = async (signal: string) => {
      let failed = false;
      try {
        logger.info({ event: "service.stopping", signal }, "Backend stopping");
      } catch {
        failed = true;
      }
      for (const closeResource of [
        () => server?.stop(true),
        () => mqtt?.stop(),
        () => commandMqtt?.stop(),
        () => {
          pushWorkerController?.abort();
          return pushWorkerTask?.catch(() => {});
        },
        () => database.client.end(),
        () => new Promise<void>((resolve) => logger.flush(() => resolve())),
      ]) {
        try {
          // Resources must close in order so dependents stop before their dependencies.
          // oxlint-disable-next-line no-await-in-loop
          await closeResource();
        } catch {
          failed = true;
          try {
            logger.error({ event: "service.resource_close_failed" }, "Resource shutdown failed");
          } catch {
            // Continue closing later resources even if the logger is unavailable.
          }
        }
      }
      if (failed) {
        process.exitCode = 1;
      }
    },
    shutdown = (signal: string) => {
      if (!stopping) {
        stopping = close(signal);
      }
      return stopping;
    };

  try {
    const [schema] = await database.client`
      SELECT
        to_regclass('public.nodes') IS NOT NULL AS nodes_ready,
        to_regclass('public.readings') IS NOT NULL AS readings_ready,
        to_regclass('public.alerts') IS NOT NULL AS alerts_ready,
        EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'alerts'
            AND column_name = 'acknowledged_by_user_id'
        ) AS alert_ack_user_column_ready,
        to_regclass('public.alert_events') IS NOT NULL AS alert_events_ready,
        to_regclass('public.admin_users') IS NOT NULL AS auth_users_ready,
        to_regclass('public.admin_sessions') IS NOT NULL AS auth_sessions_ready,
        to_regclass('public.app_users') IS NOT NULL AS app_users_ready,
        to_regclass('public.user_sessions') IS NOT NULL AS user_sessions_ready,
        to_regclass('public.node_permissions') IS NOT NULL AS node_permissions_ready,
        to_regclass('public.push_device_registrations') IS NOT NULL AS push_device_registrations_ready,
        to_regclass('public.push_tasks') IS NOT NULL AS push_tasks_ready,
        to_regclass('public.commands') IS NOT NULL AS commands_ready,
        EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'commands'
            AND column_name = 'ack_deadline_at'
        ) AS command_deadline_column_ready
    `;
    if (!isDatabaseSchemaReady(schema)) {
      throw new Error("Database schema is not ready; apply Drizzle migrations before startup");
    }

    // oxlint-disable-next-line one-var -- These dependent services are initialized in startup order.
    const auth = createAuthServiceForDatabase(database.db),
      realtime = createRealtimeAdapter({
        origin: config.authOrigin,
        secure: config.environment === "production",
        logger,
        currentSession: async (token) => {
          const user = await auth.current(token);
          return user ? { id: user.id, role: user.role } : null;
        },
        canReadNode: (actor, nodeId) => auth.hasNodePermission(actor, nodeId, "read"),
      }),
      postCommit = {
        emit: (event: Parameters<typeof toRealtimeEvent>[0]) =>
          realtime.hub.publish(toRealtimeEvent(event)),
        onError: (failure: { eventType: string; reason: "emitter_failed" }) =>
          logger.error({ event: "realtime.emit_failed", ...failure }, "Realtime event failed"),
      },
      store = createTelemetryStore(database.db, postCommit),
      ingestReading = createIngestReading(store);
    mqtt = connectTelemetryMqtt(config.mqttUrl, ingestReading, logger, {
      username: config.mqttUsername,
      password: config.mqttPassword,
      log: () => {},
    });
    commandMqtt = connectCommandMqtt(
      config.mqttUrl,
      (nodeId, commandId) =>
        commandsService?.acknowledge(nodeId, commandId) ?? Promise.resolve(false),
      logger,
      {
        username: config.mqttUsername,
        password: config.mqttPassword,
        log: () => {},
      },
    );
    // oxlint-disable-next-line one-var -- Auth and node services are separate startup dependencies.
    const nodes = new NodesService(
        new PgNodesRepository(database.db),
        () => mqtt?.isConnected() ?? false,
      ),
      alerts = new AlertsService(new PgAlertsRepository(database.db), postCommit),
      push = config.push
        ? createPushServiceForDatabase(database.db, config.push.tokenEncryptionKey)
        : undefined;
    commandsService = new CommandsService(
      new PgCommandsRepository(database.db),
      commandMqtt.publisher,
    );
    if (config.push) {
      const worker = createPushWorkerForDatabase({
        db: database.db,
        encryptionKey: config.push.tokenEncryptionKey,
        projectId: config.push.projectId,
        accessTokenProvider: createFcmAccessTokenProvider(),
      });
      pushWorkerController = new AbortController();
      pushWorkerTask = worker.run(pushWorkerController.signal);
      void pushWorkerTask.catch(() => {
        process.exitCode = 1;
        try {
          logger.error(
            { event: "push.worker_failed" },
            "FCM push worker stopped after an internal error",
          );
        } catch {
          // Worker failure reporting must not prevent shutdown from awaiting the worker.
        }
        void shutdown("push_worker_failure");
      });
    }
    server = createApp(
      auth,
      nodes,
      config.authOrigin,
      config.environment === "production",
      logger,
      alerts,
      realtime.routes,
      push,
      commandsService,
    ).listen(config.port);
    if (!config.push) {
      logger.warn(
        { event: "push.disabled_pending_tasks_accumulate" },
        "FCM push is disabled; pending push tasks will accumulate and no push notifications will be sent",
      );
    }
    logger.info({ event: "service.started", port: config.port }, "Backend started");
    process.once("SIGINT", () => void shutdown("SIGINT"));
    process.once("SIGTERM", () => void shutdown("SIGTERM"));
  } catch {
    try {
      logger.error({ event: "service.start_failed" }, "Backend startup failed");
    } catch {
      // Startup cleanup must not depend on the logger being available.
    }
    await shutdown("startup_failure");
    process.exitCode = 1;
  }
};

void start();
