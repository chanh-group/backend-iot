import { describe, expect, it } from "bun:test";
import { PgCommandsRepository } from "../../../src/modules/commands/pg.ts";
import type {
  CommandPublishStatus,
  CommandResult,
} from "../../../src/modules/commands/repository.ts";

const commandId = "086694e1-4216-4aef-9ed7-4548e0ec1a58",
  createCommandRow = (overrides: Record<string, unknown> = {}) => ({
    id: commandId,
    nodeId: "node-1",
    issuedBy: "actor-1",
    type: "ping",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    publishStatus: "pending",
    publishedAt: null,
    error: null,
    result: "pending",
    respondedAt: null,
    ackDeadlineAt: new Date("2026-01-01T00:00:30Z"),
    ...overrides,
  }),
  createRepository = (row = createCommandRow(), updatedRows: unknown[] = []) => {
    const db = {
      insert: () => ({ values: () => ({ returning: async () => [row] }) }),
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [row] }) }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => updatedRows,
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
          }),
        }),
      }),
    };
    return new PgCommandsRepository(db as never);
  };

describe("PgCommandsRepository", () => {
  it("maps persisted unknown results without treating them as invalid", async () => {
    const repository = createRepository(
        createCommandRow({ publishStatus: "published", result: "unknown" }),
      ),
      command = await repository.get("node-1", commandId);
    expect(command?.result).toBe("unknown");
    expect(command?.publishStatus).toBe("published");
  });

  it("maps every allowed database state and rejects corrupt values", async () => {
    const publishStatuses: CommandPublishStatus[] = [
        "pending",
        "published",
        "publish_failed",
        "publish_unknown",
      ],
      results: CommandResult[] = ["pending", "pong", "unknown"],
      mappedStatuses = await Promise.all(
        publishStatuses.map(
          async (publishStatus) =>
            (await createRepository(createCommandRow({ publishStatus })).get("node-1", commandId))
              ?.publishStatus,
        ),
      ),
      mappedResults = await Promise.all(
        results.map(
          async (result) =>
            (await createRepository(createCommandRow({ result })).get("node-1", commandId))?.result,
        ),
      );
    expect(mappedStatuses).toEqual(publishStatuses);
    expect(mappedResults).toEqual(results);
    await expect(
      createRepository(createCommandRow({ result: "invalid" })).get("node-1", commandId),
    ).rejects.toThrow("Invalid persisted command state");
  });

  it("supports inserts, publish transitions, timeout, and deduplicated pong updates", async () => {
    const repository = createRepository();
    expect(
      (await repository.create({ nodeId: "node-1", issuedBy: "actor-1", type: "ping" })).id,
    ).toBe(commandId);
    await repository.markPublished(commandId);
    await repository.markPublishFailed(commandId, "mqtt_publish_failed");
    await repository.markPublishUnknown(commandId);
    await repository.markResultTimedOut("node-1", commandId);
    expect(
      await createRepository(undefined, [{ id: commandId }]).acknowledgePong("node-1", commandId),
    ).toBe(true);
    expect(await repository.acknowledgePong("node-1", commandId)).toBe(false);
  });
});
