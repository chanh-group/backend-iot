import { and, eq, sql } from "drizzle-orm";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import { commands } from "../../infrastructure/db/schema.ts";
import type { CommandsRepository, NodeCommand } from "./repository.ts";

const isPublishStatus = (value: string): value is NodeCommand["publishStatus"] =>
    value === "pending" ||
    value === "published" ||
    value === "publish_failed" ||
    value === "publish_unknown",
  isCommandResult = (value: string): value is NodeCommand["result"] =>
    value === "pending" || value === "pong" || value === "unknown",
  toCommand = (row: typeof commands.$inferSelect): NodeCommand => {
    if (
      row.type !== "ping" ||
      !isPublishStatus(row.publishStatus) ||
      !isCommandResult(row.result)
    ) {
      throw new Error("Invalid persisted command state");
    }
    return {
      ...row,
      type: "ping",
      publishStatus: row.publishStatus,
      result: row.result,
    };
  };

export class PgCommandsRepository implements CommandsRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async create(command: Pick<NodeCommand, "nodeId" | "issuedBy" | "type">) {
    const [row] = await this.db.insert(commands).values(command).returning();
    if (!row) {
      throw new Error("Command insert returned no row");
    }
    return toCommand(row);
  }

  async get(nodeId: string, id: string) {
    await this.markResultTimedOut(nodeId, id);
    const [row] = await this.db
      .select()
      .from(commands)
      .where(and(eq(commands.nodeId, nodeId), eq(commands.id, id)))
      .limit(1);
    return row ? toCommand(row) : null;
  }

  async markPublished(id: string) {
    await this.db
      .update(commands)
      .set({ publishStatus: "published", publishedAt: new Date() })
      .where(and(eq(commands.id, id), eq(commands.publishStatus, "pending")));
  }

  async markPublishFailed(id: string, error: string) {
    await this.db
      .update(commands)
      .set({ publishStatus: "publish_failed", error })
      .where(and(eq(commands.id, id), eq(commands.publishStatus, "pending")));
  }

  async markResultTimedOut(nodeId: string, id: string) {
    await this.db
      .update(commands)
      .set({ result: "unknown" })
      .where(
        and(
          eq(commands.nodeId, nodeId),
          eq(commands.id, id),
          eq(commands.result, "pending"),
          sql`${commands.ackDeadlineAt} <= now()`,
        ),
      );
  }

  async markPublishUnknown(id: string) {
    await this.db
      .update(commands)
      .set({ publishStatus: "publish_unknown", error: "mqtt_publish_timeout" })
      .where(and(eq(commands.id, id), eq(commands.publishStatus, "pending")));
  }

  async acknowledgePong(nodeId: string, id: string) {
    const rows = await this.db
      .update(commands)
      .set({ result: "pong", respondedAt: new Date() })
      .where(
        and(
          eq(commands.nodeId, nodeId),
          eq(commands.id, id),
          eq(commands.type, "ping"),
          eq(commands.result, "pending"),
          sql`${commands.ackDeadlineAt} > now()`,
        ),
      )
      .returning({ id: commands.id });
    if (rows.length === 1) {
      return true;
    }
    await this.markResultTimedOut(nodeId, id);
    return false;
  }
}
