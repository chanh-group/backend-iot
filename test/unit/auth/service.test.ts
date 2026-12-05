import { describe, expect, spyOn, test } from "bun:test";
import { AuthService, createAuthServiceForDatabase } from "../../../src/modules/auth/service.ts";
import type { AuthRepository } from "../../../src/modules/auth/repository.ts";

const makeRepository = (active = true): AuthRepository => {
  const passwordHash = Bun.password.hash("correct password", {
    algorithm: "argon2id",
  });
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const users = { id: "admin-id", username: "admin", active, passwordHash: "" };
  return {
    findUser: async () => ({ ...users, passwordHash: await passwordHash }) as never,
    removeExpiredSessions: async () => {},
    createSession: async () => {},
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
