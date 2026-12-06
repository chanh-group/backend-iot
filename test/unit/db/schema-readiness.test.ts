import { describe, expect, test } from "bun:test";
import { isDatabaseSchemaReady } from "../../../src/infrastructure/db/schema-readiness.ts";

const readySchema = {
  nodes_ready: true,
  readings_ready: true,
  alerts_ready: true,
  alert_ack_user_column_ready: true,
  alert_events_ready: true,
  auth_users_ready: true,
  auth_sessions_ready: true,
  app_users_ready: true,
  user_sessions_ready: true,
  node_permissions_ready: true,
  push_device_registrations_ready: true,
  push_tasks_ready: true,
  commands_ready: true,
  command_deadline_column_ready: true,
};

describe("database schema readiness", () => {
  test("accepts a schema with all required tables", () => {
    expect(isDatabaseSchemaReady(readySchema)).toBe(true);
  });

  test("rejects startup when the ACK actor column is missing", () => {
    expect(isDatabaseSchemaReady({ ...readySchema, alert_ack_user_column_ready: false })).toBe(
      false,
    );
  });

  test("rejects startup when any required table is missing", () => {
    for (const table of [
      "nodes_ready",
      "readings_ready",
      "alerts_ready",
      "alert_events_ready",
      "auth_users_ready",
      "auth_sessions_ready",
      "app_users_ready",
      "user_sessions_ready",
      "node_permissions_ready",
      "push_device_registrations_ready",
      "push_tasks_ready",
      "commands_ready",
      "command_deadline_column_ready",
    ] as const) {
      expect(isDatabaseSchemaReady({ ...readySchema, [table]: false })).toBe(false);
    }
    expect(isDatabaseSchemaReady(undefined)).toBe(false);
  });
});
