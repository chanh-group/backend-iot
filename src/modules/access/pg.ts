import { and, asc, eq } from "drizzle-orm";
import { PostgresError } from "postgres";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import { appUsers, nodePermissions, userSessions } from "../../infrastructure/db/schema.ts";
import type {
  AccessRepository,
  AppUserSummary,
  NodeGrantSummary,
  NodePermission,
} from "./repository.ts";

export class PgAccessRepository implements AccessRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async listUsers(): Promise<AppUserSummary[]> {
    const users = await this.db
        .select({
          id: appUsers.id,
          username: appUsers.username,
          isActive: appUsers.isActive,
          createdAt: appUsers.createdAt,
        })
        .from(appUsers)
        .orderBy(asc(appUsers.createdAt), asc(appUsers.id)),
      grants = await this.db
        .select({
          userId: nodePermissions.userId,
          nodeId: nodePermissions.nodeId,
          permission: nodePermissions.permission,
        })
        .from(nodePermissions)
        .orderBy(asc(nodePermissions.nodeId)),
      grantsByUser = new Map<string, NodeGrantSummary[]>();

    for (const grant of grants) {
      if (grant.permission === "read" || grant.permission === "write") {
        const list = grantsByUser.get(grant.userId) ?? [];
        list.push({ nodeId: grant.nodeId, permission: grant.permission });
        grantsByUser.set(grant.userId, list);
      }
    }

    return users.map((user) => ({
      ...user,
      permissions: grantsByUser.get(user.id) ?? [],
    }));
  }

  async createUser(input: { username: string; passwordHash: string }) {
    try {
      const [user] = await this.db.insert(appUsers).values(input).returning();
      if (!user) {
        throw new Error("Creating application user returned no row");
      }
      return { kind: "created" as const, user };
    } catch (error) {
      if (
        error instanceof PostgresError &&
        error.code === "23505" &&
        error.constraint_name === "app_users_username_unique"
      ) {
        return { kind: "conflict" as const };
      }
      throw error;
    }
  }

  async grantNodePermission(input: { userId: string; nodeId: string; permission: NodePermission }) {
    try {
      await this.db
        .insert(nodePermissions)
        .values(input)
        .onConflictDoUpdate({
          target: [nodePermissions.userId, nodePermissions.nodeId],
          set: { permission: input.permission },
        });
      return { kind: "granted" as const };
    } catch (error) {
      if (
        error instanceof PostgresError &&
        error.code === "23503" &&
        (error.constraint_name === "node_permissions_user_id_app_users_id_fk" ||
          error.constraint_name === "node_permissions_node_id_nodes_node_id_fk")
      ) {
        return { kind: "not_found" as const };
      }
      throw error;
    }
  }

  async revokeNodePermission(input: { userId: string; nodeId: string }) {
    const [deleted] = await this.db
      .delete(nodePermissions)
      .where(
        and(eq(nodePermissions.userId, input.userId), eq(nodePermissions.nodeId, input.nodeId)),
      )
      .returning({ userId: nodePermissions.userId });
    if (deleted) {
      return { kind: "revoked" as const };
    }
    // oxlint-disable-next-line one-var -- This lookup is needed only when no grant was deleted.
    const [user] = await this.db
      .select({ id: appUsers.id })
      .from(appUsers)
      .where(eq(appUsers.id, input.userId))
      .limit(1);
    return user ? { kind: "revoked" as const } : { kind: "not_found" as const };
  }

  async disableUser(userId: string) {
    return this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: appUsers.id })
        .from(appUsers)
        .where(eq(appUsers.id, userId))
        .for("update");
      if (!user) {
        return { kind: "not_found" as const };
      }
      await tx.update(appUsers).set({ isActive: false }).where(eq(appUsers.id, userId));
      await tx.delete(userSessions).where(eq(userSessions.userId, userId));
      return { kind: "disabled" as const };
    });
  }

  async getNodePermission(input: { userId: string; nodeId: string }) {
    const [grant] = await this.db
      .select({ permission: nodePermissions.permission })
      .from(nodePermissions)
      .where(
        and(eq(nodePermissions.userId, input.userId), eq(nodePermissions.nodeId, input.nodeId)),
      )
      .limit(1);
    return grant?.permission === "read" || grant?.permission === "write" ? grant.permission : null;
  }
}
