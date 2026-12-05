import type { InferSelectModel } from "drizzle-orm";
import type { nodes, readings } from "../../infrastructure/db/schema.ts";

export type Reading = Omit<InferSelectModel<typeof readings>, "receivedAt"> & {
  receivedAt: string;
};
export type NodeSummary = InferSelectModel<typeof nodes> & {
  latest: Reading | null;
};

export interface NodesRepository {
  list: () => Promise<NodeSummary[]>;
  latest: (nodeId: string) => Promise<Reading | null>;
  // oxlint-disable-next-line max-params -- Repository history takes distinct filter and pagination inputs.
  history: (
    nodeId: string,
    from: Date,
    to: Date,
    limit: number,
    cursor?: { receivedAt: string; id: bigint },
  ) => Promise<Reading[]>;
  exists: (nodeId: string) => Promise<boolean>;
}
