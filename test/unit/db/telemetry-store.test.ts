import { describe, expect, test } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { lastSeenAtSql } from "../../../src/infrastructure/db/timestamps.ts";
import { createTelemetryStore } from "../../../src/infrastructure/db/telemetry-store.ts";
import type { createDbClient } from "../../../src/infrastructure/db/client.ts";
import type { Telemetry } from "../../../src/telemetry/validate.ts";

const telemetry = {
  node_id: "node-1",
  temperature: 23,
  humidity: 90,
  gas: 10,
  fan: 0,
  buzzer: 0,
  mode: "auto",
  state: "NORMAL",
  sensor_ok: true,
  rssi: -60,
  uptime: 1,
} satisfies Telemetry;

// oxlint-disable-next-line one-var -- Keep the test fixture factory separate from its data fixture.
const mockTelemetryDb = (
  options: {
    failAlertEvent?: boolean;
    activeAlert?: { id: string; status: "open" | "ack"; type: string; value: number };
  } = {},
) => {
  let selectCount = 0,
    committed = false;
  const selected = [
      [{ nodeId: telemetry.node_id }],
      options.activeAlert ? [options.activeAlert] : [],
    ],
    query = {
      select: () => {
        const result = selected[selectCount++] ?? [];
        return {
          from: () => ({
            where: () => ({
              for: async () => result,
              limit: async () => result,
            }),
          }),
        };
      },
      insert: () => ({
        values: (value: { type?: string; transition?: string }) => {
          if (options.failAlertEvent && value.transition) {
            return Promise.reject(new Error("event insert failed"));
          }
          return value.type === "humidity_high"
            ? { returning: async () => [{ id: "alert-1" }] }
            : Promise.resolve([]);
        },
      }),
      update: () => ({ set: () => ({ where: async () => [] }) }),
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const result = await work(query);
        committed = true;
        return result;
      },
      committed: () => committed,
    };
  return query;
};

describe("lastSeenAtSql", () => {
  test("encodes Date as a timestamp driver parameter in greatest", () => {
    const receivedAt = new Date("2026-12-03T10:20:30.456Z"),
      query = new PgDialect().sqlToQuery(lastSeenAtSql(receivedAt));

    expect(query.sql).toContain('greatest("nodes"."last_seen_at", $1)');
    expect(query.params).toEqual([receivedAt.toISOString()]);
    expect(query.params[0]).not.toBeInstanceOf(Date);
  });

  test("emits telemetry and alert only after transaction commit", async () => {
    const db = mockTelemetryDb(),
      events: unknown[] = [],
      store = createTelemetryStore(db as unknown as ReturnType<typeof createDbClient>["db"], {
        emit: (event) => {
          expect(db.committed()).toBe(true);
          events.push(event);
        },
      });
    expect(await store.saveIfActive(telemetry, new Date("2026-01-02T03:04:05Z"))).toBe(true);
    expect(events).toMatchObject([
      { type: "telemetry.received" },
      { type: "alert.opened", alert: { id: "alert-1", status: "open" } },
    ]);
  });

  test("emits resolved alerts after commit", async () => {
    const db = mockTelemetryDb({
        activeAlert: { id: "alert-1", status: "ack", type: "humidity_high", value: 90 },
      }),
      events: unknown[] = [],
      store = createTelemetryStore(db as unknown as ReturnType<typeof createDbClient>["db"], {
        emit: (event) => {
          events.push(event);
        },
      });
    await store.saveIfActive({ ...telemetry, humidity: 60 }, new Date());
    expect(events).toMatchObject([
      { type: "telemetry.received" },
      { type: "alert.resolved", alert: { id: "alert-1", status: "resolved", value: 90 } },
    ]);
  });

  test("reports emitter failures safely without changing committed ingestion", async () => {
    const db = mockTelemetryDb(),
      failures: unknown[] = [],
      store = createTelemetryStore(db as unknown as ReturnType<typeof createDbClient>["db"], {
        emit: async () => {
          throw new Error("private telemetry payload");
        },
        onError: (failure) => {
          failures.push(failure);
        },
      });
    expect(await store.saveIfActive(telemetry, new Date())).toBe(true);
    expect(db.committed()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failures).toEqual([
      { eventType: "telemetry.received", reason: "emitter_failed" },
      { eventType: "alert.opened", reason: "emitter_failed" },
    ]);
  });

  test("does not emit when a transition write rolls back", async () => {
    const db = mockTelemetryDb({ failAlertEvent: true }),
      emit = () => {
        throw new Error("must not emit before commit");
      },
      store = createTelemetryStore(db as unknown as ReturnType<typeof createDbClient>["db"], {
        emit,
      });
    await expect(store.saveIfActive(telemetry, new Date())).rejects.toThrow("event insert failed");
    expect(db.committed()).toBe(false);
  });
});
