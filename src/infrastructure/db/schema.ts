import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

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
