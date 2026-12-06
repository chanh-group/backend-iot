import { expect, it } from "bun:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import { commands } from "../../../src/infrastructure/db/schema.ts";

it("defines ping-only persisted command state and node history index", () => {
  const config = getTableConfig(commands);
  expect(config.name).toBe("commands");
  expect(config.indexes.map(({ config: index }) => index.name)).toContain(
    "commands_node_created_id_idx",
  );
  expect(config.checks.map(({ name }) => name)).toEqual([
    "commands_type_check",
    "commands_publish_status_check",
    "commands_result_check",
  ]);
});

it("extends the persisted result CHECK to allow unknown after the deadline", async () => {
  const migration = await Bun.file(
    new URL("../../../drizzle/0010_command_pong_deadline.sql", import.meta.url),
  ).text();
  expect(migration).toContain("CHECK (\"result\" IN ('pending', 'pong', 'unknown'))");
});
