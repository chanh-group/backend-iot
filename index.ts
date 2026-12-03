import { createTelemetryStore } from "./src/infrastructure/db/telemetry-store.ts";
import { createDbClient } from "./src/infrastructure/db/client.ts";
import { connectTelemetryMqtt } from "./src/infrastructure/mqtt/telemetry-client.ts";
import { createLogger } from "./src/infrastructure/logging/logger.ts";
import { loadConfig } from "./src/config.ts";
import { createIngestReading } from "./src/modules/readings/ingest-reading.ts";
import { app } from "./src/app.ts";

async function start() {
  const config = loadConfig();
  const logger = createLogger(config);
  const database = createDbClient(config.databaseUrl);
  let mqtt: ReturnType<typeof connectTelemetryMqtt> | undefined;
  let server: ReturnType<typeof app.listen> | undefined;
  let stopping: Promise<void> | undefined;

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
      () => database.client.end(),
      () => new Promise<void>((resolve) => logger.flush(() => resolve())),
    ]) {
      try {
        await closeResource();
      } catch {
        failed = true;
        try {
          logger.error(
            { event: "service.resource_close_failed" },
            "Resource shutdown failed",
          );
        } catch {
          // Continue closing later resources even if the logger is unavailable.
        }
      }
    }
    if (failed) process.exitCode = 1;
  };

  const shutdown = (signal: string) => {
    if (!stopping) stopping = close(signal);
    return stopping;
  };

  try {
    const [schema] = await database.client`
      SELECT
        to_regclass('public.nodes') IS NOT NULL AS nodes_ready,
        to_regclass('public.readings') IS NOT NULL AS readings_ready
    `;
    if (!schema?.nodes_ready || !schema.readings_ready) {
      throw new Error(
        "Database schema is not ready; apply Drizzle migrations before startup",
      );
    }

    const store = createTelemetryStore(database.db);
    const ingestReading = createIngestReading(store);
    mqtt = connectTelemetryMqtt(config.mqttUrl, ingestReading, logger, {
      username: config.mqttUsername,
      password: config.mqttPassword,
      log: () => {},
    });
    server = app.listen(config.port);
    logger.info(
      { event: "service.started", port: config.port },
      "Backend started",
    );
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
}

void start();
