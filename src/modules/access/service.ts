import type { AccessRepository, NodePermission } from "./repository.ts";

export interface AccessActor {
  id: string;
  role: "admin" | "user";
}

export class AccessService {
  constructor(private readonly repository: AccessRepository) {}

  async listUsers(actor: AccessActor) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    return { kind: "listed" as const, users: await this.repository.listUsers() };
  }

  async createUser(actor: AccessActor, input: { username: string; passwordHash: string }) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!input.username.trim() || !input.passwordHash.trim()) {
      return { kind: "invalid" as const };
    }
    return this.repository.createUser(input);
  }

  async grantNodePermission(
    actor: AccessActor,
    input: { userId: string; nodeId: string; permission: NodePermission },
  ) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!input.userId.trim() || !input.nodeId.trim()) {
      return { kind: "invalid" as const };
    }
    return this.repository.grantNodePermission(input);
  }

  async revokeNodePermission(actor: AccessActor, input: { userId: string; nodeId: string }) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!input.userId.trim() || !input.nodeId.trim()) {
      return { kind: "invalid" as const };
    }
    return this.repository.revokeNodePermission(input);
  }

  async disableUser(actor: AccessActor, userId: string) {
    if (actor.role !== "admin") {
      return { kind: "forbidden" as const };
    }
    if (!userId.trim()) {
      return { kind: "invalid" as const };
    }
    return this.repository.disableUser(userId);
  }

  async hasNodePermission(
    actor: AccessActor,
    nodeId: string,
    requested: NodePermission,
  ): Promise<boolean> {
    if (actor.role === "admin") {
      return true;
    }
    if (!nodeId.trim()) {
      return false;
    }
    const permission = await this.repository.getNodePermission({ userId: actor.id, nodeId });
    return permission === "write" || permission === requested;
  }
}
