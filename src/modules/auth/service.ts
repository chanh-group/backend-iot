import { createHash, randomBytes } from "node:crypto";
import { AuthConstants } from "./constants.ts";
import { AuthPg } from "./pg.ts";
import type { AuthRepository } from "./repository.ts";
import { AccessService } from "../access/service.ts";
import { PgAccessRepository } from "../access/pg.ts";
import type { NodePermission } from "../access/repository.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex"),
  opaque = () => randomBytes(32).toString("base64url");

interface Attempt {
  failures: number;
  inFlight: number;
  startedAt: number;
}

export class AuthService {
  private readonly attempts = new Map<string, Attempt>();
  private readonly dummyHash = Bun.password.hash(opaque(), {
    algorithm: "argon2id",
  });

  constructor(
    private readonly repository: AuthRepository,
    private readonly access?: AccessService,
  ) {}

  async login(username: string, password: string, ip: string) {
    const now = Date.now();
    while (true) {
      const oldest = this.attempts.entries().next().value as [string, Attempt] | undefined;
      if (
        !oldest ||
        oldest[1].startedAt > now - AuthConstants.policy.windowMs ||
        oldest[1].inFlight > 0
      ) {
        break;
      }
      this.attempts.delete(oldest[0]);
    }
    // oxlint-disable-next-line one-var -- Attempt lookup follows stale-entry cleanup.
    const previous = this.attempts.get(ip);
    if (previous && previous.startedAt <= now - AuthConstants.policy.windowMs) {
      this.attempts.delete(ip);
    }
    if (
      previous &&
      previous.startedAt > now - AuthConstants.policy.windowMs &&
      previous.failures + previous.inFlight >= AuthConstants.policy.maxFailures
    ) {
      return { kind: "limited" as const };
    }
    if (!previous && this.attempts.size >= AuthConstants.policy.maxTrackedIps) {
      return { kind: "limited" as const };
    }
    // oxlint-disable-next-line one-var -- Entry selection follows rate-limit checks and is stateful.
    const entry =
      previous && previous.startedAt > now - AuthConstants.policy.windowMs
        ? previous
        : { failures: 0, inFlight: 0, startedAt: now };
    entry.inFlight += 1;
    this.attempts.set(ip, entry);
    try {
      // oxlint-disable-next-line one-var -- Password verification depends on the repository result.
      const user = await this.repository.findUser(username),
        validPassword = await Bun.password.verify(
          password,
          user?.passwordHash ?? (await this.dummyHash),
        );
      if (!user || !user.active || !validPassword) {
        entry.failures += 1;
        return { kind: "invalid" as const };
      }
      await this.repository.removeExpiredSessions(new Date(now));
      // oxlint-disable-next-line one-var -- Generate a session token only after user verification and cleanup.
      const token = opaque(),
        sessionCreated = await this.repository.createSession(
          user,
          hash(token),
          new Date(now + AuthConstants.policy.sessionMs),
        );
      if (!sessionCreated) {
        entry.failures += 1;
        return { kind: "invalid" as const };
      }
      entry.failures = 0;
      return {
        kind: "success" as const,
        token,
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
        },
      };
    } finally {
      entry.inFlight -= 1;
      if (entry.failures === 0 && entry.inFlight === 0) {
        this.attempts.delete(ip);
      }
    }
  }

  async current(token: string | undefined) {
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      return null;
    }
    const user = await this.repository.findActiveSessionUser(hash(token), new Date());
    return user ? { id: user.id, username: user.username, role: user.role } : null;
  }

  async listUsers(actor: { id: string; role: "admin" | "user" }) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!this.access) {
      return { kind: "unavailable" as const };
    }
    return this.access.listUsers(actor);
  }

  async createUser(
    actor: { id: string; role: "admin" | "user" },
    username: string,
    password: string,
  ) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (await this.repository.findUser(username)) {
      return { kind: "conflict" as const };
    }
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" }),
      result = await this.access?.createUser(actor, { username, passwordHash });
    if (!result) {
      return { kind: "unavailable" as const };
    }
    if (result.kind !== "created") {
      return result;
    }
    return {
      kind: "created" as const,
      user: { id: result.user.id, username: result.user.username, role: "user" as const },
    };
  }

  async grantNodePermission(
    actor: { id: string; role: "admin" | "user" },
    input: { userId: string; nodeId: string; permission?: NodePermission },
  ) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!this.access) {
      return { kind: "unavailable" as const };
    }
    return this.access.grantNodePermission(actor, {
      ...input,
      permission: input.permission ?? "read",
    });
  }

  async hasNodePermission(
    actor: { id: string; role: "admin" | "user" },
    nodeId: string,
    permission: NodePermission,
  ) {
    return this.access?.hasNodePermission(actor, nodeId, permission) ?? false;
  }

  async revokeNodePermission(
    actor: { id: string; role: "admin" | "user" },
    userId: string,
    nodeId: string,
  ) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!this.access) {
      return { kind: "unavailable" as const };
    }
    return this.access.revokeNodePermission(actor, { userId, nodeId });
  }

  async disableUser(actor: { id: string; role: "admin" | "user" }, userId: string) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!this.access) {
      return { kind: "unavailable" as const };
    }
    return this.access.disableUser(actor, userId);
  }

  async logout(token: string | undefined) {
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      await this.repository.deleteSession(hash(token));
    }
  }
}

// oxlint-disable-next-line one-var -- Database factory is a separate exported composition entry point.
export const createAuthServiceForDatabase = (
  db: ConstructorParameters<typeof PgAccessRepository>[0],
) => new AuthService(new AuthPg(db), new AccessService(new PgAccessRepository(db)));
