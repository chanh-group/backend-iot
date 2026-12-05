export interface ReadingCursor {
  receivedAt: string;
  id: bigint;
}

const cursorTimestampPattern =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})\.(?<micros>\d{6})Z$/;

// oxlint-disable-next-line one-var -- This parser is a standalone exported utility.
export const parseUtcIsoDateTime = (value: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    return null;
  }
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19)
    ? date
    : null;
};

// oxlint-disable-next-line one-var -- Cursor timestamp validation is a separate private helper.
const isValidCursorTimestamp = (value: string): boolean => {
    const match = cursorTimestampPattern.exec(value);
    if (!match) {
      return false;
    }
    // oxlint-disable-next-line one-var -- Capture conversion precedes calendar validity checks.
    const parts = Object.values(match.groups ?? {}).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    // oxlint-disable-next-line one-var -- Destructuring names the date components used by UTC setters.
    const [year, month, day, hour, minute, second] = parts;
    // oxlint-disable-next-line one-var -- Build the UTC calendar date only after parsing its components.
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, 0);
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day &&
      date.getUTCHours() === hour &&
      date.getUTCMinutes() === minute &&
      date.getUTCSeconds() === second
    );
  },
  toMicrosUtc = (date: Date) =>
    date.toISOString().replace(/(?<milliseconds>\.\d{3})Z$/, "$<milliseconds>000Z");

// oxlint-disable-next-line one-var, max-params -- Oxfmt's const-arrow output triggers one-var; keep this cursor encoder as a standalone public API.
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

// oxlint-disable-next-line one-var, max-params -- Oxfmt's const-arrow output triggers one-var; keep this cursor decoder as a standalone public API.
export const decodeReadingCursor = (
  value: string | undefined,
  version: number,
  nodeId: string,
  from: Date,
  to: Date,
): ReadingCursor | undefined | null => {
  if (value === undefined) {
    return undefined;
  }
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Decode bytes only after validating the base64url alphabet.
    const raw = Buffer.from(value, "base64url");
    if (raw.toString("base64url") !== value) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Parse the JSON only after canonical base64url validation.
    const cursor: unknown = JSON.parse(raw.toString("utf8"));
    if (typeof cursor !== "object" || cursor === null || Array.isArray(cursor)) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Narrow parsed JSON only after confirming it is a record.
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
    ) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Parse the bigint only after validating the decimal string.
    const id = BigInt(fields.i);
    if (
      fields.r < toMicrosUtc(from) ||
      fields.r >= toMicrosUtc(to) ||
      id <= 0n ||
      id > 9_223_372_036_854_775_807n
    ) {
      return null;
    }
    return { receivedAt: fields.r, id };
  } catch {
    return null;
  }
};
