import { describe, expect, it } from "bun:test";
import { CommandsService, PublishOutcomeUnknown } from "../../../src/modules/commands/service.ts";
import type { CommandsRepository, NodeCommand } from "../../../src/modules/commands/repository.ts";

const command: NodeCommand = {
    id: "086694e1-4216-4aef-9ed7-4548e0ec1a58",
    nodeId: "kho_A_01",
    issuedBy: "actor-id",
    type: "ping",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    publishStatus: "pending",
    result: "pending",
    publishedAt: null,
    error: null,
    respondedAt: null,
    ackDeadlineAt: new Date(Date.now() + 30_000),
  },
  fakeRepository = (): CommandsRepository & { state: NodeCommand } => {
    const repository = {
      state: structuredClone(command),
      async create() {
        return this.state;
      },
      async get(nodeId: string, id: string) {
        if (
          nodeId === this.state.nodeId &&
          id === this.state.id &&
          this.state.result === "pending" &&
          this.state.ackDeadlineAt.getTime() <= Date.now()
        ) {
          this.state.result = "unknown";
        }
        return nodeId === this.state.nodeId && id === this.state.id ? this.state : null;
      },
      async markPublished() {
        this.state.publishStatus = "published";
      },
      async markPublishFailed(_id: string, error: string) {
        this.state.publishStatus = "publish_failed";
        this.state.error = error;
      },
      async markResultTimedOut(nodeId: string, id: string) {
        if (
          nodeId === this.state.nodeId &&
          id === this.state.id &&
          this.state.result === "pending" &&
          this.state.ackDeadlineAt.getTime() <= Date.now()
        ) {
          this.state.result = "unknown";
        }
      },
      async markPublishUnknown(_id: string) {
        this.state.publishStatus = "publish_unknown";
        this.state.error = "mqtt_publish_timeout";
      },
      async acknowledgePong(nodeId: string, id: string) {
        if (
          nodeId !== this.state.nodeId ||
          id !== this.state.id ||
          this.state.result !== "pending" ||
          this.state.ackDeadlineAt.getTime() <= Date.now()
        ) {
          if (this.state.ackDeadlineAt.getTime() <= Date.now()) {
            this.state.result = "unknown";
          }
          return false;
        }
        this.state.result = "pong";
        return true;
      },
    };
    return repository;
  };

describe("CommandsService ping", () => {
  it("persists then publishes the exact mock command without retain", async () => {
    const repository = fakeRepository();
    let sent: unknown;
    // oxlint-disable-next-line one-var -- Capture is initialized separately for the publish assertion.
    const service = new CommandsService(repository, {
        async publish(topic, payload, options) {
          sent = { topic, body: JSON.parse(payload), options };
        },
      }),
      result = await service.ping("kho_A_01", "actor-id");
    expect(sent).toEqual({
      topic: "granary/kho_A_01/mock/cmd",
      body: { command_id: command.id, type: "ping" },
      options: { qos: 1, retain: false },
    });
    expect(result.publishStatus).toBe("published");
    expect(result.result).toBe("pending");
  });

  it("does not claim execution when publish fails", async () => {
    const repository = fakeRepository(),
      service = new CommandsService(repository, {
        publish: async () => {
          throw new Error("offline");
        },
      }),
      result = await service.ping("kho_A_01", "actor-id");
    expect(result.publishStatus).toBe("publish_failed");
    expect(result.result).toBe("pending");
  });

  it("does not record publish failure when persisting PUBACK success fails", async () => {
    const repository = fakeRepository();
    let markedFailed = false;
    repository.markPublished = async () => {
      throw new Error("database unavailable");
    };
    repository.markPublishFailed = async () => {
      markedFailed = true;
    };
    // oxlint-disable-next-line one-var -- Persistence failure is injected after repository setup.
    const service = new CommandsService(repository, { publish: async () => {} });
    await expect(service.ping(command.nodeId, command.issuedBy)).rejects.toThrow(
      "database unavailable",
    );
    expect(markedFailed).toBe(false);
  });

  it("records unknown publish outcome after its bounded callback wait", async () => {
    const repository = fakeRepository(),
      service = new CommandsService(repository, {
        publish: async () => {
          throw new PublishOutcomeUnknown();
        },
      }),
      result = await service.ping(command.nodeId, command.issuedBy);
    expect(result.publishStatus).toBe("publish_unknown");
    expect(result.result).toBe("pending");
  });

  it("lazily expires commands and rejects pong after the persisted deadline", async () => {
    const repository = fakeRepository(),
      service = new CommandsService(repository, { publish: async () => {} });
    repository.state.ackDeadlineAt = new Date(Date.now() - 1);
    expect(await service.acknowledge(command.nodeId, command.id)).toBe(false);
    // oxlint-disable-next-line one-var -- Read after the timeout transition verifies lazy state persistence.
    const expired = await service.get(command.nodeId, command.id);
    expect(expired?.result).toBe("unknown");
  });

  it("preserves a pong received before the MQTT publish callback", async () => {
    const repository = fakeRepository(),
      service = new CommandsService(repository, {
        publish: async () => {
          await service.acknowledge(command.nodeId, command.id);
        },
      }),
      result = await service.ping(command.nodeId, command.issuedBy);
    expect(result.publishStatus).toBe("published");
    expect(result.result).toBe("pong");
  });

  it("deduplicates pong and scopes it to the node", async () => {
    const repository = fakeRepository(),
      service = new CommandsService(repository, { publish: async () => {} });
    expect(await service.get(command.nodeId, command.id)).toEqual(command);
    expect(await service.acknowledge("other-node", command.id)).toBe(false);
    expect(await service.acknowledge(command.nodeId, command.id)).toBe(true);
    expect(await service.acknowledge(command.nodeId, command.id)).toBe(false);
  });
});
