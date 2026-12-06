import type { appUsers } from "../../infrastructure/db/schema.ts";

export type AppUser = typeof appUsers.$inferSelect;
export type NodePermission = "read" | "write";

export type CreateUserResult = { kind: "created"; user: AppUser } | { kind: "conflict" };
export type GrantNodePermissionResult = { kind: "granted" } | { kind: "not_found" };
export type RevokeNodePermissionResult = { kind: "revoked" } | { kind: "not_found" };
export type DisableUserResult = { kind: "disabled" } | { kind: "not_found" };

export interface AccessRepository {
  createUser: (input: { username: string; passwordHash: string }) => Promise<CreateUserResult>;
  grantNodePermission: (input: {
    userId: string;
    nodeId: string;
    permission: NodePermission;
  }) => Promise<GrantNodePermissionResult>;
  revokeNodePermission: (input: {
    userId: string;
    nodeId: string;
  }) => Promise<RevokeNodePermissionResult>;
  disableUser: (userId: string) => Promise<DisableUserResult>;
  getNodePermission: (input: { userId: string; nodeId: string }) => Promise<NodePermission | null>;
}
