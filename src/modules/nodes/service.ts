import { NodesConstants } from "./constants.ts";
import type { NodeRecord, NodeSummary, NodesRepository, Reading } from "./repository.ts";
import { toReadingDto, type ReadingDto } from "./dto/readings.ts";
import {
  decodeReadingCursor as decodeCursor,
  encodeReadingCursor,
  type ReadingCursor,
} from "./utc-cursor.ts";

export type { ReadingCursor } from "./utc-cursor.ts";
// oxlint-disable-next-line max-params -- Cursor version is bound here; decoding keeps query identity fields explicit.
export const decodeReadingCursor = (
  value: string | undefined,
  nodeId: string,
  from: Date,
  to: Date,
) => decodeCursor(value, NodesConstants.cursorVersion, nodeId, from, to);

export interface NodeReadingsPage {
  items: ReadingDto[];
  next_cursor: string | null;
}

export type NodeFreshness = "fresh" | "stale" | "unknown" | "no_telemetry";

// oxlint-disable-next-line one-var -- Freshness classification is a named domain rule.
const getNodeFreshness = (
  lastSeenAt: Date | null,
  now: Date,
  brokerConnected: boolean,
): NodeFreshness => {
  if (!lastSeenAt) {
    return "no_telemetry";
  }
  if (!brokerConnected) {
    return "unknown";
  }
  return now.getTime() - lastSeenAt.getTime() > NodesConstants.telemetryStaleAfterMs
    ? "stale"
    : "fresh";
};

export class NodesService {
  constructor(
    private readonly repository: NodesRepository,
    private readonly brokerConnected: () => boolean = () => false,
  ) {}

  async create(input: Pick<NodeRecord, "nodeId" | "name" | "location">) {
    const node = await this.repository.create(input);
    return node ? { kind: "created" as const, node } : { kind: "conflict" as const };
  }

  async update(nodeId: string, input: Partial<Pick<NodeRecord, "name" | "location" | "isActive">>) {
    const node = await this.repository.update(nodeId, input);
    return node ? { kind: "updated" as const, node } : { kind: "not_found" as const };
  }

  async list(now?: Date): Promise<(NodeSummary & { freshness: NodeFreshness })[]> {
    const listedNodes = await this.repository.list(),
      checkedAt = now ?? new Date(),
      brokerConnected = this.brokerConnected();
    return listedNodes.map((node) => ({
      ...node,
      freshness: getNodeFreshness(node.lastSeenAt, checkedAt, brokerConnected),
    }));
  }

  async latest(nodeId: string): Promise<Reading | null> {
    if (!(await this.repository.exists(nodeId))) {
      return null;
    }
    return this.repository.latest(nodeId);
  }

  // oxlint-disable-next-line max-params -- History query parameters are distinct bounds and pagination inputs.
  async history(
    nodeId: string,
    from: Date,
    to: Date,
    limit: number,
    cursor?: ReadingCursor,
  ): Promise<NodeReadingsPage> {
    const readings = await this.repository.history(nodeId, from, to, limit + 1, cursor),
      hasMore = readings.length > limit,
      page = hasMore ? readings.slice(0, limit) : readings,
      lastReading = page.at(-1);
    return {
      items: page.map(toReadingDto),
      next_cursor:
        hasMore && lastReading
          ? encodeReadingCursor(
              NodesConstants.cursorVersion,
              nodeId,
              from,
              to,
              lastReading.receivedAt,
              lastReading.id,
            )
          : null,
    };
  }

  exists(nodeId: string): Promise<boolean> {
    return this.repository.exists(nodeId);
  }
}

export { NodesConstants };
