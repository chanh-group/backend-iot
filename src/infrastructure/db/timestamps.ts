import { sql } from "drizzle-orm";
import { nodes } from "./schema.ts";

export const lastSeenAtSql = (receivedAt: Date) =>
  sql`greatest(${nodes.lastSeenAt}, ${sql.param(receivedAt, nodes.lastSeenAt)})`;
