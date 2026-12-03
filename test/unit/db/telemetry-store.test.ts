import { describe, expect, test } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { lastSeenAtSql } from "../../../src/infrastructure/db/timestamps.ts";

describe("lastSeenAtSql", () => {
  test("encodes Date as a timestamp driver parameter in greatest", () => {
    const receivedAt = new Date("2026-12-03T10:20:30.456Z");
    const query = new PgDialect().sqlToQuery(lastSeenAtSql(receivedAt));

    expect(query.sql).toContain('greatest("nodes"."last_seen_at", $1)');
    expect(query.params).toEqual([receivedAt.toISOString()]);
    expect(query.params[0]).not.toBeInstanceOf(Date);
  });
});
