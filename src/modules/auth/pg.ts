import { and, eq, gt, lte } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../../infrastructure/db/schema.ts";
import type { AuthRepository } from "./repository.ts";

export class AuthPg implements AuthRepository {
  constructor(private readonly db: PostgresJsDatabase<typeof schema>) {}

  async findUser(username: string) {
    const [user] = await this.db
      .select()
      .from(schema.adminUsers)
      .where(eq(schema.adminUsers.username, username))
      .limit(1);
    return user;
  }

  async removeExpiredSessions(now: Date) {
    await this.db
      .delete(schema.adminSessions)
      .where(lte(schema.adminSessions.expiresAt, now));
  }

  async createSession(userId: string, tokenHash: string, expiresAt: Date) {
    await this.db
      .insert(schema.adminSessions)
      .values({ userId, tokenHash, expiresAt });
  }

  async findActiveSessionUser(tokenHash: string, now: Date) {
    const [row] = await this.db
      .select({ user: schema.adminUsers })
      .from(schema.adminSessions)
      .innerJoin(
        schema.adminUsers,
        eq(schema.adminSessions.userId, schema.adminUsers.id),
      )
      .where(
        and(
          eq(schema.adminSessions.tokenHash, tokenHash),
          gt(schema.adminSessions.expiresAt, now),
          eq(schema.adminUsers.active, true),
        ),
      )
      .limit(1);
    return row?.user ?? null;
  }

  async deleteSession(tokenHash: string) {
    await this.db
      .delete(schema.adminSessions)
      .where(eq(schema.adminSessions.tokenHash, tokenHash));
  }
}
