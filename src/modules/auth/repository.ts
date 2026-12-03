import type * as schema from "../../infrastructure/db/schema.ts";

export interface AuthRepository {
  findUser(
    username: string,
  ): Promise<typeof schema.adminUsers.$inferSelect | undefined>;
  removeExpiredSessions(now: Date): Promise<void>;
  createSession(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void>;
  findActiveSessionUser(
    tokenHash: string,
    now: Date,
  ): Promise<typeof schema.adminUsers.$inferSelect | null>;
  deleteSession(tokenHash: string): Promise<void>;
}
