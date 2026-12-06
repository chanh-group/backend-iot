export type CommandPublishStatus = "pending" | "published" | "publish_failed" | "publish_unknown";
export type CommandResult = "pending" | "pong" | "unknown";

export interface NodeCommand {
  id: string;
  nodeId: string;
  issuedBy: string;
  type: "ping";
  createdAt: Date;
  publishStatus: CommandPublishStatus;
  result: CommandResult;
  publishedAt: Date | null;
  error: string | null;
  respondedAt: Date | null;
  ackDeadlineAt: Date;
}

export interface CommandsRepository {
  create: (command: Pick<NodeCommand, "nodeId" | "issuedBy" | "type">) => Promise<NodeCommand>;
  get: (nodeId: string, id: string) => Promise<NodeCommand | null>;
  markPublished: (id: string) => Promise<void>;
  markPublishFailed: (id: string, error: string) => Promise<void>;
  markPublishUnknown: (id: string) => Promise<void>;
  markResultTimedOut: (nodeId: string, id: string) => Promise<void>;
  acknowledgePong: (nodeId: string, id: string) => Promise<boolean>;
}
