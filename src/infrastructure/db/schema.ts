import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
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
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("admin_users_singleton_check", sql`${table.singleton} = true`),
  ],
);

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
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("admin_sessions_expiry_idx").on(table.expiresAt)],
);

export const nodes = pgTable("nodes", {
  nodeId: text("node_id").primaryKey(),
  name: text("name"),
  location: text("location"),
  isActive: boolean("is_active").notNull().default(true),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }),
});

export const readings = pgTable(
  "readings",
  {
    id: bigint("id", { mode: "bigint" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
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
