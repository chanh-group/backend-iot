import { sql } from "drizzle-orm";
import { nodes } from "./schema.ts";

export function lastSeenAtSql(receivedAt: Date) {
  return sql`greatest(${nodes.lastSeenAt}, ${sql.param(receivedAt, nodes.lastSeenAt)})`;
}
