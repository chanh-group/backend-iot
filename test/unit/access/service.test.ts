import { describe, expect, test } from "bun:test";
import { AccessService } from "../../../src/modules/access/service.ts";
import type { NodePermission } from "../../../src/modules/access/repository.ts";

const admin = { id: "admin-1", role: "admin" as const },
  user = { id: "user-1", role: "user" as const };

describe("AccessService", () => {
  test("allows only admins to create users and persist password hashes", async () => {
    const created: unknown[] = [],
      service = new AccessService({
        createUser: async (input) => {
          created.push(input);
          return {
            kind: "created",
            user: { id: "user-1", ...input },
          } as never;
        },
        grantNodePermission: async () => ({ kind: "granted" }),
        revokeNodePermission: async () => ({ kind: "revoked" }),
        disableUser: async () => ({ kind: "disabled" }),
        getNodePermission: async () => null,
      });

    expect(await service.createUser(user, { username: "new", passwordHash: "hash" })).toEqual({
      kind: "forbidden",
    });
    expect(await service.createUser(admin, { username: "  ", passwordHash: "hash" })).toEqual({
      kind: "invalid",
    });
    expect(await service.createUser(admin, { username: "valid", passwordHash: "  " })).toEqual({
      kind: "invalid",
    });
    expect(
      await service.createUser(admin, { username: "new", passwordHash: "hash" }),
    ).toMatchObject({
      kind: "created",
    });
    expect(created).toEqual([{ username: "new", passwordHash: "hash" }]);
  });

  test("allows admins to assign or replace read/write grants, never deny", async () => {
    const assignments: NodePermission[] = [],
      service = new AccessService({
        createUser: async () => {
          throw new Error("Unexpected create user call");
        },
        grantNodePermission: async ({ permission }) => {
          assignments.push(permission);
          return { kind: "granted" };
        },
        revokeNodePermission: async () => ({ kind: "revoked" }),
        disableUser: async () => ({ kind: "disabled" }),
        getNodePermission: async () => null,
      });

    expect(
      await service.grantNodePermission(user, {
        userId: "user-1",
        nodeId: "node-1",
        permission: "read",
      }),
    ).toEqual({ kind: "forbidden" });
    expect(
      await service.grantNodePermission(admin, {
        userId: " ",
        nodeId: "node-1",
        permission: "write",
      }),
    ).toEqual({ kind: "invalid" });
    expect(
      await service.grantNodePermission(admin, {
        userId: "user-1",
        nodeId: "node-1",
        permission: "write",
      }),
    ).toEqual({ kind: "granted" });
    expect(assignments).toEqual(["write"]);
  });

  test("allows admins to revoke grants and disable users idempotently", async () => {
    const service = new AccessService({
      createUser: async () => {
        throw new Error("Unexpected create user call");
      },
      grantNodePermission: async () => ({ kind: "granted" }),
      revokeNodePermission: async ({ userId }) =>
        userId === "missing" ? { kind: "not_found" } : { kind: "revoked" },
      disableUser: async (userId) =>
        userId === "missing" ? { kind: "not_found" } : { kind: "disabled" },
      getNodePermission: async () => null,
    });

    expect(await service.revokeNodePermission(user, { userId: "u1", nodeId: "n1" })).toEqual({
      kind: "forbidden",
    });
    expect(await service.revokeNodePermission(admin, { userId: "u1", nodeId: "n1" })).toEqual({
      kind: "revoked",
    });
    expect(await service.revokeNodePermission(admin, { userId: "missing", nodeId: "n1" })).toEqual({
      kind: "not_found",
    });
    expect(await service.disableUser(admin, "u1")).toEqual({ kind: "disabled" });
    expect(await service.disableUser(admin, "missing")).toEqual({ kind: "not_found" });
    expect(await service.disableUser(user, "u1")).toEqual({ kind: "forbidden" });
    expect(await service.disableUser(admin, "  ")).toEqual({ kind: "invalid" });
  });

  test("treats write as read while requiring write for mutations", async () => {
    const permissions = new Map<string, NodePermission>([
        [["user-1", "node-1"].join(":"), "write"],
      ]),
      service = new AccessService({
        createUser: async () => {
          throw new Error("Unexpected create user call");
        },
        grantNodePermission: async () => {
          throw new Error("Unexpected permission grant");
        },
        revokeNodePermission: async () => ({ kind: "revoked" }),
        disableUser: async () => ({ kind: "disabled" }),
        getNodePermission: async ({ userId, nodeId }) =>
          permissions.get([userId, nodeId].join(":")) ?? null,
      });

    expect(await service.hasNodePermission(user, "node-1", "read")).toBe(true);
    expect(await service.hasNodePermission(user, "node-1", "write")).toBe(true);
    expect(await service.hasNodePermission(user, "node-2", "read")).toBe(false);
    expect(await service.hasNodePermission(admin, "node-2", "write")).toBe(true);
  });
});
