import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  primaryKey,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const adminUsers = pgTable(
  "admin_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    username: text("username").notNull().unique(),
    singleton: boolean("singleton").notNull().default(true).unique(),
    passwordHash: text("password_hash").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [check("admin_users_singleton_check", sql`${table.singleton} = true`)],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const appUsers = pgTable("app_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const userSessions = pgTable("user_sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => appUsers.id, { onDelete: "restrict" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [index("admin_sessions_expiry_idx").on(table.expiresAt)],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const nodes = pgTable("nodes", {
  nodeId: text("node_id").primaryKey(),
  name: text("name"),
  location: text("location"),
  isActive: boolean("is_active").notNull().default(true),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }),
});

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const nodePermissions = pgTable(
  "node_permissions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.nodeId, { onDelete: "restrict" }),
    permission: text("permission").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.nodeId] }),
    check("node_permissions_permission_check", sql`${table.permission} IN ('read', 'write')`),
  ],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.nodeId, { onDelete: "restrict" }),
    type: text("type").notNull(),
    value: doublePrecision("value").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    acknowledgedAt: timestamp("acknowledged_at", {
      withTimezone: true,
      mode: "date",
    }),
    acknowledgedBy: uuid("acknowledged_by").references(() => adminUsers.id, {
      onDelete: "restrict",
    }),
    acknowledgedByUserId: uuid("acknowledged_by_user_id").references(() => appUsers.id, {
      onDelete: "restrict",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    check("alerts_status_check", sql`${table.status} IN ('open', 'ack', 'resolved')`),
    index("alerts_node_created_id_idx").on(table.nodeId, table.createdAt.desc(), table.id.desc()),
    uniqueIndex("alerts_one_active_per_node_type_idx")
      .on(table.nodeId, table.type)
      .where(sql`${table.status} IN ('open', 'ack')`),
  ],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const pushDeviceRegistrations = pgTable(
  "push_device_registrations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    deviceId: text("device_id").notNull(),
    tokenCiphertext: text("token_ciphertext").notNull(),
    adminSessionId: uuid("admin_session_id").references(() => adminSessions.id, {
      onDelete: "cascade",
    }),
    userSessionId: uuid("user_session_id").references(() => userSessions.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("push_device_registrations_admin_device_idx").on(
      table.adminSessionId,
      table.deviceId,
    ),
    uniqueIndex("push_device_registrations_user_device_idx").on(
      table.userSessionId,
      table.deviceId,
    ),
    check(
      "push_device_registrations_one_session_check",
      sql`(${table.adminSessionId} IS NOT NULL AND ${table.userSessionId} IS NULL) OR (${table.adminSessionId} IS NULL AND ${table.userSessionId} IS NOT NULL)`,
    ),
  ],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const pushTasks = pgTable(
  "push_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "restrict" }),
    transition: text("transition").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    lastErrorCode: text("last_error_code"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("push_tasks_alert_transition_idx").on(table.alertId, table.transition),
    index("push_tasks_pending_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    check(
      "push_tasks_transition_check",
      sql`${table.transition} IN ('opened', 'acknowledged', 'resolved')`,
    ),
    check("push_tasks_status_check", sql`${table.status} IN ('pending', 'accepted', 'failed')`),
    check("push_tasks_attempts_check", sql`${table.attempts} >= 0`),
  ],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const alertEvents = pgTable(
  "alert_events",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "restrict" }),
    nodeId: text("node_id").notNull(),
    transition: text("transition").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "alert_events_transition_check",
      sql`${table.transition} IN ('opened', 'acknowledged', 'resolved')`,
    ),
  ],
);

// oxlint-disable-next-line one-var -- Each table is an independent Drizzle schema export.
export const commands = pgTable(
  "commands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.nodeId, { onDelete: "restrict" }),
    issuedBy: text("issued_by").notNull(),
    type: text("type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    publishStatus: text("publish_status").notNull().default("pending"),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    error: text("error"),
    result: text("result").notNull().default("pending"),
    respondedAt: timestamp("responded_at", { withTimezone: true, mode: "date" }),
    ackDeadlineAt: timestamp("ack_deadline_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now() + interval '30 seconds'`),
  },
  (table) => [
    index("commands_node_created_id_idx").on(table.nodeId, table.createdAt.desc(), table.id.desc()),
    check("commands_type_check", sql`${table.type} = 'ping'`),
    check(
      "commands_publish_status_check",
      sql`${table.publishStatus} IN ('pending', 'published', 'publish_failed', 'publish_unknown')`,
    ),
    check("commands_result_check", sql`${table.result} IN ('pending', 'pong', 'unknown')`),
  ],
);

// oxlint-disable-next-line one-var -- Reading schema declaration remains separate from command table.
export const readings = pgTable(
  "readings",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.nodeId, { onDelete: "restrict" }),
    temperature: doublePrecision("temperature").notNull(),
    humidity: doublePrecision("humidity").notNull(),
    gas: doublePrecision("gas").notNull(),
    fan: integer("fan").notNull(),
    buzzer: integer("buzzer").notNull(),
    mode: text("mode").notNull(),
    state: text("state").notNull(),
    sensorOk: boolean("sensor_ok").notNull(),
    rssi: doublePrecision("rssi").notNull(),
    uptime: doublePrecision("uptime").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("readings_node_received_id_idx").on(
      table.nodeId,
      table.receivedAt.desc(),
      table.id.desc(),
    ),
  ],
);
