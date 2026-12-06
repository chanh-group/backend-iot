import { and, eq, gt, lte } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../../infrastructure/db/schema.ts";
import type { AuthRepository, AuthUser } from "./repository.ts";

export class AuthPg implements AuthRepository {
  constructor(private readonly db: PostgresJsDatabase<typeof schema>) {}

  async findUser(username: string): Promise<AuthUser | undefined> {
    // oxlint-disable-next-line one-var -- Both tables must be checked to reject ambiguous identities.
    const [admin] = await this.db
        .select()
        .from(schema.adminUsers)
        .where(eq(schema.adminUsers.username, username))
        .limit(1),
      [user] = await this.db
        .select()
        .from(schema.appUsers)
        .where(eq(schema.appUsers.username, username))
        .limit(1);
    if (admin && user) {
      return undefined;
    }
    if (admin) {
      return { ...admin, role: "admin" };
    }
    return user ? { ...user, active: user.isActive, role: "user" } : undefined;
  }

  async removeExpiredSessions(now: Date) {
    await this.db.delete(schema.adminSessions).where(lte(schema.adminSessions.expiresAt, now));
    await this.db.delete(schema.userSessions).where(lte(schema.userSessions.expiresAt, now));
  }

  async createSession(user: AuthUser, tokenHash: string, expiresAt: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (user.role === "admin") {
        const [activeAdmin] = await tx
          .select({ id: schema.adminUsers.id })
          .from(schema.adminUsers)
          .where(and(eq(schema.adminUsers.id, user.id), eq(schema.adminUsers.active, true)))
          .for("update");
        if (!activeAdmin) {
          return false;
        }
        await tx.insert(schema.adminSessions).values({ userId: user.id, tokenHash, expiresAt });
      } else {
        const [activeUser] = await tx
          .select({ id: schema.appUsers.id })
          .from(schema.appUsers)
          .where(and(eq(schema.appUsers.id, user.id), eq(schema.appUsers.isActive, true)))
          .for("update");
        if (!activeUser) {
          return false;
        }
        await tx.insert(schema.userSessions).values({ userId: user.id, tokenHash, expiresAt });
      }
      return true;
    });
  }

  async findActiveSessionUser(tokenHash: string, now: Date) {
    const [admin] = await this.db
      .select({ id: schema.adminUsers.id, username: schema.adminUsers.username })
      .from(schema.adminSessions)
      .innerJoin(schema.adminUsers, eq(schema.adminSessions.userId, schema.adminUsers.id))
      .where(
        and(
          eq(schema.adminSessions.tokenHash, tokenHash),
          gt(schema.adminSessions.expiresAt, now),
          eq(schema.adminUsers.active, true),
        ),
      )
      .limit(1);
    if (admin) {
      return { ...admin, active: true, role: "admin" as const };
    }
    // oxlint-disable-next-line one-var -- User session lookup follows the admin-session miss.
    const [user] = await this.db
      .select({
        id: schema.appUsers.id,
        username: schema.appUsers.username,
        active: schema.appUsers.isActive,
      })
      .from(schema.userSessions)
      .innerJoin(schema.appUsers, eq(schema.userSessions.userId, schema.appUsers.id))
      .where(
        and(
          eq(schema.userSessions.tokenHash, tokenHash),
          gt(schema.userSessions.expiresAt, now),
          eq(schema.appUsers.isActive, true),
        ),
      )
      .limit(1);
    return user ? { ...user, role: "user" as const } : null;
  }

  async deleteSession(tokenHash: string) {
    await this.db.delete(schema.adminSessions).where(eq(schema.adminSessions.tokenHash, tokenHash));
    await this.db.delete(schema.userSessions).where(eq(schema.userSessions.tokenHash, tokenHash));
  }
}
