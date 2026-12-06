import type { CommandsRepository, NodeCommand } from "./repository.ts";

export class PublishOutcomeUnknown extends Error {}

export interface CommandPublisher {
  publish: (topic: string, payload: string, options: { qos: 1; retain: false }) => Promise<void>;
}

export class CommandsService {
  constructor(
    private readonly repository: CommandsRepository,
    private readonly publisher: CommandPublisher,
  ) {}

  async ping(nodeId: string, issuedBy: string): Promise<NodeCommand> {
    const command = await this.repository.create({ nodeId, issuedBy, type: "ping" });
    try {
      await this.publisher.publish(
        `granary/${nodeId}/mock/cmd`,
        JSON.stringify({ command_id: command.id, type: "ping" }),
        { qos: 1, retain: false },
      );
    } catch (error) {
      if (error instanceof PublishOutcomeUnknown) {
        await this.repository.markPublishUnknown(command.id);
      } else {
        await this.repository.markPublishFailed(command.id, "mqtt_publish_failed");
      }
      return (await this.repository.get(nodeId, command.id)) ?? command;
    }
    await this.repository.markPublished(command.id);
    return (await this.repository.get(nodeId, command.id)) ?? command;
  }

  get(nodeId: string, id: string) {
    return this.repository.get(nodeId, id);
  }

  acknowledge(nodeId: string, id: string) {
    return this.repository.acknowledgePong(nodeId, id);
  }
}
