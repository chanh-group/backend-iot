import { and, eq, gt } from "drizzle-orm";
import type { createDbClient } from "../../infrastructure/db/client.ts";
import {
  adminSessions,
  adminUsers,
  appUsers,
  pushDeviceRegistrations,
  userSessions,
} from "../../infrastructure/db/schema.ts";
import type { PushRepository, PushSession } from "./repository.ts";

export class PgPushRepository implements PushRepository {
  constructor(private readonly db: ReturnType<typeof createDbClient>["db"]) {}

  async findActiveSession(tokenHash: string, role: PushSession["role"], now: Date) {
    if (role === "admin") {
      const [session] = await this.db
        .select({ id: adminSessions.id })
        .from(adminSessions)
        .innerJoin(adminUsers, eq(adminSessions.userId, adminUsers.id))
        .where(
          and(
            eq(adminSessions.tokenHash, tokenHash),
            gt(adminSessions.expiresAt, now),
            eq(adminUsers.active, true),
          ),
        );
      return session?.id ?? null;
    }

    const [session] = await this.db
      .select({ id: userSessions.id })
      .from(userSessions)
      .innerJoin(appUsers, eq(userSessions.userId, appUsers.id))
      .where(
        and(
          eq(userSessions.tokenHash, tokenHash),
          gt(userSessions.expiresAt, now),
          eq(appUsers.isActive, true),
        ),
      );
    return session?.id ?? null;
  }

  async register(session: PushSession, deviceId: string, tokenCiphertext: string) {
    if (session.role === "admin") {
      await this.db
        .insert(pushDeviceRegistrations)
        .values({ adminSessionId: session.id, deviceId, tokenCiphertext })
        .onConflictDoUpdate({
          target: [pushDeviceRegistrations.adminSessionId, pushDeviceRegistrations.deviceId],
          set: { tokenCiphertext, updatedAt: new Date() },
        });
      return;
    }
    await this.db
      .insert(pushDeviceRegistrations)
      .values({ userSessionId: session.id, deviceId, tokenCiphertext })
      .onConflictDoUpdate({
        target: [pushDeviceRegistrations.userSessionId, pushDeviceRegistrations.deviceId],
        set: { tokenCiphertext, updatedAt: new Date() },
      });
  }

  async unregister(session: PushSession, deviceId: string) {
    await this.db
      .delete(pushDeviceRegistrations)
      .where(
        and(
          session.role === "admin"
            ? eq(pushDeviceRegistrations.adminSessionId, session.id)
            : eq(pushDeviceRegistrations.userSessionId, session.id),
          eq(pushDeviceRegistrations.deviceId, deviceId),
        ),
      );
  }
}
