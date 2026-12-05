export type ReadingCursor = { receivedAt: string; id: bigint };

const cursorTimestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/;

export const parseUtcIsoDateTime = (value: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))
    return null;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 19) === value.slice(0, 19)
    ? date
    : null;
};

const isValidCursorTimestamp = (value: string): boolean => {
  const match = cursorTimestampPattern.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year!, month! - 1, day!);
  date.setUTCHours(hour!, minute!, second!, 0);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
};

const toMicrosUtc = (date: Date) =>
  date.toISOString().replace(/(\.\d{3})Z$/, "$1000Z");

export const encodeReadingCursor = (
  version: number,
  nodeId: string,
  from: Date,
  to: Date,
  receivedAt: string,
  id: bigint,
) =>
  Buffer.from(
    JSON.stringify({
      v: version,
      n: nodeId,
      f: from.toISOString(),
      t: to.toISOString(),
      r: receivedAt,
      i: id.toString(),
    }),
  ).toString("base64url");

export const decodeReadingCursor = (
  value: string | undefined,
  version: number,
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
      fields.v !== version ||
      fields.n !== nodeId ||
      fields.f !== from.toISOString() ||
      fields.t !== to.toISOString() ||
      typeof fields.r !== "string" ||
      !isValidCursorTimestamp(fields.r) ||
      typeof fields.i !== "string" ||
      !/^[1-9]\d*$/.test(fields.i)
    )
      return null;
    const id = BigInt(fields.i);
    if (
      fields.r < toMicrosUtc(from) ||
      fields.r >= toMicrosUtc(to) ||
      id <= 0n ||
      id > 9_223_372_036_854_775_807n
    )
      return null;
    return { receivedAt: fields.r, id };
  } catch {
    return null;
  }
};
