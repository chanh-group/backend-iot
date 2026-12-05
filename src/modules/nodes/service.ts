import { NodesConstants } from "./constants.ts";
import type { NodeSummary, NodesRepository, Reading } from "./repository.ts";
import { toReadingDto, type ReadingDto } from "./dto/readings.ts";
import {
  decodeReadingCursor as decodeCursor,
  encodeReadingCursor,
  type ReadingCursor,
} from "./utc-cursor.ts";

export type { ReadingCursor } from "./utc-cursor.ts";
export const decodeReadingCursor = (
  value: string | undefined,
  nodeId: string,
  from: Date,
  to: Date,
) => decodeCursor(value, NodesConstants.cursorVersion, nodeId, from, to);

export type NodeReadingsPage = {
  items: ReadingDto[];
  next_cursor: string | null;
};

export class NodesService {
  constructor(private readonly repository: NodesRepository) {}

  list(): Promise<NodeSummary[]> {
    return this.repository.list();
  }

  async latest(nodeId: string): Promise<Reading | null> {
    if (!(await this.repository.exists(nodeId))) return null;
    return this.repository.latest(nodeId);
  }

  async history(
    nodeId: string,
    from: Date,
    to: Date,
    limit: number,
    cursor?: ReadingCursor,
  ): Promise<NodeReadingsPage> {
    const readings = await this.repository.history(
      nodeId,
      from,
      to,
      limit + 1,
      cursor,
    );
    const hasMore = readings.length > limit;
    const page = hasMore ? readings.slice(0, limit) : readings;
    return {
      items: page.map(toReadingDto),
      next_cursor:
        hasMore && page.length > 0
          ? encodeReadingCursor(
              NodesConstants.cursorVersion,
              nodeId,
              from,
              to,
              page[page.length - 1]!.receivedAt,
              page[page.length - 1]!.id,
            )
          : null,
    };
  }

  exists(nodeId: string): Promise<boolean> {
    return this.repository.exists(nodeId);
  }
}

export { NodesConstants };
