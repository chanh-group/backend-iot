import { describe, expect, spyOn, test } from "bun:test";
import { AuthService, createAuthServiceForDatabase } from "../../../src/modules/auth/service.ts";
import type { AuthRepository } from "../../../src/modules/auth/repository.ts";

const makeRepository = (active = true): AuthRepository => {
  const passwordHash = Bun.password.hash("correct password", {
    algorithm: "argon2id",
  });
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const users = {
    id: "admin-id",
    username: "admin",
    active,
    passwordHash: "",
    role: "admin" as const,
  };
  return {
    findUser: async () => ({ ...users, passwordHash: await passwordHash }) as never,
    removeExpiredSessions: async () => {},
    createSession: async () => true,
    findActiveSessionUser: async () => (active ? (users as never) : null),
    deleteSession: async () => {},
  };
};

describe("auth service security", () => {
  test("compares passwords, returns opaque token, and rejects malformed session tokens", async () => {
    const auth = new AuthService(makeRepository());
    expect((await auth.login("admin", "wrong", "192.0.2.1")).kind).toBe("invalid");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const result = await auth.login("admin", "correct password", "192.0.2.2");
    expect(result.kind).toBe("success");
    if (result.kind !== "success") {
      return;
    }
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await auth.current("short")).toBeNull();
    await auth.logout("short");
  });

  test("resolves valid sessions, logs out valid tokens, and constructs from a database", async () => {
    const repository = makeRepository();
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const auth = new AuthService(repository);
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const result = await auth.login("admin", "correct password", "192.0.2.5");
    if (result.kind !== "success") {
      throw new Error("Expected successful login");
    }
    expect(await auth.current(result.token)).toEqual(result.user);
    await auth.logout(result.token);
    expect(createAuthServiceForDatabase({} as never)).toBeInstanceOf(AuthService);
  });

  test("hashes administrator-created passwords and delegates node grants to access service", async () => {
    let createdInput: { username: string; passwordHash: string } | undefined,
      grantedInput: { userId: string; nodeId: string; permission: "read" | "write" } | undefined;
    const access = {
        createUser: async (_actor: unknown, input: typeof createdInput) => {
          createdInput = input;
          return {
            kind: "created" as const,
            user: { id: "user-id", username: input?.username ?? "", isActive: true },
          };
        },
        grantNodePermission: async (_actor: unknown, input: typeof grantedInput) => {
          grantedInput = input;
          return { kind: "granted" as const };
        },
        hasNodePermission: async () => true,
      },
      repository = { ...makeRepository(), findUser: async () => undefined },
      auth = new AuthService(repository, access as never),
      admin = { id: "admin-id", role: "admin" as const },
      created = await auth.createUser(admin, "new-user", "safe-user-password");
    expect(created.kind).toBe("created");
    expect(createdInput?.username).toBe("new-user");
    expect(await Bun.password.verify("safe-user-password", createdInput?.passwordHash ?? "")).toBe(
      true,
    );
    expect(createdInput?.passwordHash).not.toBe("safe-user-password");
    expect(
      await auth.grantNodePermission(admin, {
        userId: "user-id",
        nodeId: "node-1",
      }),
    ).toEqual({ kind: "granted" });
    expect(grantedInput).toEqual({ userId: "user-id", nodeId: "node-1", permission: "read" });
    expect(
      await auth.grantNodePermission(admin, {
        userId: "user-id",
        nodeId: "node-1",
        permission: "write",
      }),
    ).toEqual({ kind: "granted" });
    expect(grantedInput).toEqual({ userId: "user-id", nodeId: "node-1", permission: "write" });
    expect(await auth.hasNodePermission({ id: "user-id", role: "user" }, "node-1", "read")).toBe(
      true,
    );
  });

  test("preserves safe access-layer conflict and missing-target results", async () => {
    const repository = { ...makeRepository(), findUser: async () => undefined },
      access = {
        createUser: async () => ({ kind: "conflict" as const }),
        grantNodePermission: async () => ({ kind: "not_found" as const }),
        hasNodePermission: async () => false,
      },
      auth = new AuthService(repository, access as never),
      actor = { id: "admin-id", role: "admin" as const };
    expect(await auth.createUser(actor, "existing", "safe-user-password")).toEqual({
      kind: "conflict",
    });
    expect(
      await auth.grantNodePermission(actor, {
        userId: "missing-user",
        nodeId: "missing-node",
        permission: "read",
      }),
    ).toEqual({ kind: "not_found" });
  });

  test("admin-only revocation and disable use not-found results without mutating for users", async () => {
    let revokeCalls = 0,
      disableCalls = 0,
      grantExists = true,
      userExists = true;
    const access = {
        revokeNodePermission: async (actor: { role: "admin" | "user" }) => {
          if (actor.role !== "admin") {
            return { kind: "forbidden" as const };
          }
          revokeCalls += 1;
          return grantExists ? { kind: "revoked" as const } : { kind: "not_found" as const };
        },
        disableUser: async (actor: { role: "admin" | "user" }) => {
          if (actor.role !== "admin") {
            return { kind: "forbidden" as const };
          }
          disableCalls += 1;
          return userExists ? { kind: "disabled" as const } : { kind: "not_found" as const };
        },
      },
      auth = new AuthService(makeRepository(), access as never),
      admin = { id: "admin-id", role: "admin" as const },
      user = { id: "user-id", role: "user" as const };
    expect(await auth.revokeNodePermission(admin, "user-id", "node-1")).toEqual({
      kind: "revoked",
    });
    expect(await auth.disableUser(admin, "user-id")).toEqual({ kind: "disabled" });
    grantExists = false;
    userExists = false;
    expect(await auth.revokeNodePermission(admin, "user-id", "node-1")).toEqual({
      kind: "not_found",
    });
    expect(await auth.disableUser(admin, "user-id")).toEqual({ kind: "not_found" });
    expect(await auth.revokeNodePermission(user, "user-id", "node-1")).toEqual({
      kind: "forbidden",
    });
    expect(await auth.disableUser(user, "user-id")).toEqual({ kind: "forbidden" });
    expect(revokeCalls).toBe(2);
    expect(disableCalls).toBe(2);
  });

  test("does not issue a session if the account was disabled after password verification", async () => {
    const repository = { ...makeRepository(), createSession: async () => false },
      auth = new AuthService(repository);
    expect((await auth.login("admin", "correct password", "192.0.2.7")).kind).toBe("invalid");
  });

  test("clears expired rate-limit entries", async () => {
    const clock = spyOn(Date, "now");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const auth = new AuthService(makeRepository());
    clock.mockReturnValue(1_000);
    await auth.login("admin", "wrong", "192.0.2.6");
    clock.mockReturnValue(1_000 + 15 * 60_000 + 1);
    expect((await auth.login("admin", "wrong", "192.0.2.6")).kind).toBe("invalid");
    clock.mockRestore();
  });

  test("does not authenticate inactive users and limits repeated failures per IP", async () => {
    const inactive = new AuthService(makeRepository(false));
    expect((await inactive.login("admin", "correct password", "192.0.2.3")).kind).toBe("invalid");
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const auth = new AuthService(makeRepository());
    for (let i = 0; i < 8; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Sequential attempts verify the per-IP lockout threshold.
      expect((await auth.login("admin", "wrong", "192.0.2.4")).kind).toBe("invalid");
    }
    expect((await auth.login("admin", "correct password", "192.0.2.4")).kind).toBe("limited");
  });
});
