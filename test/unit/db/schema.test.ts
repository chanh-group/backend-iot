import { describe, expect, test } from "bun:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  adminSessions,
  adminUsers,
  appUsers,
  alertEvents,
  alerts,
  nodePermissions,
  nodes,
  readings,
  userSessions,
} from "../../../src/infrastructure/db/schema.ts";

describe("telemetry database schema", () => {
  test("uses the node ID primary key and defaults nodes to active", () => {
    const config = getTableConfig(nodes);
    expect(config.columns.find((column) => column.name === "node_id")?.primary).toBe(true);
    expect(config.columns.find((column) => column.name === "is_active")?.default).toBe(true);
  });

  test("enforces a single admin and hashed, expiring sessions", () => {
    const users = getTableConfig(adminUsers);
    expect(users.columns.find((column) => column.name === "singleton")?.default).toBe(true);
    expect(users.checks).toHaveLength(1);
    expect(users.indexes).toHaveLength(0);

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const sessions = getTableConfig(adminSessions);
    expect(sessions.columns.map((column) => column.name)).toEqual([
      "id",
      "user_id",
      "token_hash",
      "expires_at",
      "created_at",
    ]);
    expect(sessions.indexes[0]?.config.name).toBe("admin_sessions_expiry_idx");
    expect(sessions.foreignKeys[0]?.reference().foreignTable).toBe(adminUsers);
  });

  test("defines separate application users, sessions, and explicit node grants", () => {
    const users = getTableConfig(appUsers),
      sessions = getTableConfig(userSessions),
      grants = getTableConfig(nodePermissions);
    expect(users.name).toBe("app_users");
    expect(users.columns.map((column) => column.name)).toEqual([
      "id",
      "username",
      "password_hash",
      "is_active",
      "created_at",
    ]);
    expect(users.columns.find((column) => column.name === "is_active")?.default).toBe(true);
    expect(sessions.name).toBe("user_sessions");
    expect(sessions.foreignKeys[0]?.reference().foreignTable).toBe(appUsers);
    expect(grants.name).toBe("node_permissions");
    expect(grants.columns.map((column) => column.name)).toEqual([
      "user_id",
      "node_id",
      "permission",
    ]);
    expect(grants.primaryKeys[0]?.getName()).toBe("node_permissions_user_id_node_id_pk");
    expect(grants.checks).toHaveLength(1);
    expect(grants.foreignKeys.map((foreignKey) => foreignKey.reference().foreignTable)).toEqual([
      appUsers,
      nodes,
    ]);
    expect(grants.foreignKeys.every((foreignKey) => foreignKey.onDelete === "restrict")).toBe(true);
  });

  test("stores allowed alert transitions with an identity key and alert foreign key", () => {
    const config = getTableConfig(alertEvents);
    expect(config.columns.map((column) => column.name)).toEqual([
      "id",
      "alert_id",
      "node_id",
      "transition",
      "created_at",
    ]);
    expect(alertEvents.id.mapFromDriverValue("9007199254740993")).toBe(9007199254740993n);
    expect(config.checks).toHaveLength(1);
    expect(config.foreignKeys[0]?.reference()).toMatchObject({
      columns: [{ name: "alert_id" }],
      foreignTable: alerts,
      foreignColumns: [{ name: "id" }],
    });
    expect(config.foreignKeys[0]?.onDelete).toBe("restrict");
  });

  test("maps bigint reading IDs without losing integer precision", () => {
    expect(readings.id.mapFromDriverValue("9007199254740993")).toBe(9007199254740993n);
  });

  test("keeps complete readings and indexes node history newest-first", () => {
    const config = getTableConfig(readings);
    expect(config.columns.map((column) => column.name)).toEqual([
      "id",
      "node_id",
      "temperature",
      "humidity",
      "gas",
      "fan",
      "buzzer",
      "mode",
      "state",
      "sensor_ok",
      "rssi",
      "uptime",
      "received_at",
    ]);
    expect(config.indexes).toHaveLength(1);
    expect(config.indexes[0]?.config.name).toBe("readings_node_received_id_idx");
    expect(config.indexes[0]?.config.columns).toMatchObject([
      { name: "node_id", indexConfig: { order: "asc" } },
      { name: "received_at", indexConfig: { order: "desc" } },
      { name: "id", indexConfig: { order: "desc" } },
    ]);

    expect(config.foreignKeys).toHaveLength(1);
    // oxlint-disable-next-line one-var, prefer-destructuring -- Separate declarations preserve test setup/act/assert phases. Explicit indexing clarifies the selected result position.
    const foreignKey = config.foreignKeys[0];
    expect(foreignKey?.onDelete).toBe("restrict");
    expect(foreignKey?.reference()).toMatchObject({
      columns: [{ name: "node_id" }],
      foreignTable: nodes,
      foreignColumns: [{ name: "node_id" }],
    });
  });
});
