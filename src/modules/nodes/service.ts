import { nodesCursorVersion, nodesPolicy } from "./constants.ts";
import type { NodeSummary, NodesRepository, Reading } from "./repository.ts";
import { toReadingDto, type ReadingDto } from "./dto/readings.ts";

export type ReadingCursor = { receivedAt: string; id: bigint };
export type NodeReadingsPage = {
  items: ReadingDto[];
  next_cursor: string | null;
};

const encodeCursor = (nodeId: string, from: Date, to: Date, reading: Reading) =>
  Buffer.from(
    JSON.stringify({
      v: nodesCursorVersion,
      n: nodeId,
      f: from.toISOString(),
      t: to.toISOString(),
      r: reading.receivedAt,
      i: reading.id.toString(),
    }),
  ).toString("base64url");

const cursorTimestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/;

const isValidCursorTimestamp = (value: string) => {
  const match = cursorTimestampPattern.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0);
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day) &&
    date.getUTCHours() === Number(hour) &&
    date.getUTCMinutes() === Number(minute) &&
    date.getUTCSeconds() === Number(second)
  );
};

const toMicrosUtc = (date: Date) =>
  date.toISOString().replace(/(\.\d{3})Z$/, "$1000Z");

export const decodeReadingCursor = (
  value: string | undefined,
  nodeId: string,
  from: Date,
  to: Date,
): ReadingCursor | undefined | null => {
  if (value === undefined) return undefined;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
    const raw = Buffer.from(value, "base64url");
    if (raw.toString("base64url") !== value) return null;
    const cursor: unknown = JSON.parse(raw.toString("utf8"));
    if (typeof cursor !== "object" || cursor === null || Array.isArray(cursor))
      return null;
    const fields = cursor as Record<string, unknown>;
    if (
      fields.v !== nodesCursorVersion ||
      fields.n !== nodeId ||
      fields.f !== from.toISOString() ||
      fields.t !== to.toISOString() ||
      typeof fields.r !== "string" ||
      !isValidCursorTimestamp(fields.r) ||
      typeof fields.i !== "string" ||
      !/^[1-9]\d*$/.test(fields.i)
    )
      return null;
    const id = BigInt(fields.i as string);
    if (
      fields.r < toMicrosUtc(from) ||
      fields.r >= toMicrosUtc(to) ||
      id <= 0n ||
      id > 9_223_372_036_854_775_807n
    )
      return null;
    return { receivedAt: fields.r as string, id };
  } catch {
    return null;
  }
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
          ? encodeCursor(nodeId, from, to, page[page.length - 1]!)
          : null,
    };
  }

  exists(nodeId: string): Promise<boolean> {
    return this.repository.exists(nodeId);
  }
}

export { nodesPolicy };
