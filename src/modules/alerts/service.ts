import { AlertsConstants } from "./constants.ts";
import { emitPostCommit, type PostCommitEmitter } from "../post-commit.ts";
import type {
  Alert,
  AlertActor,
  AlertListItem,
  AlertStatus,
  AlertsRepository,
} from "./repository.ts";

interface AlertFilters {
  nodeId?: string;
  status?: AlertStatus;
  from?: Date;
  to?: Date;
}

export interface AlertCursor {
  createdAt: string;
  id: string;
}

export interface AlertsPage {
  items: AlertListItem[];
  next_cursor: string | null;
}

const cursorTimestampPattern =
    /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})\.(?<micros>\d{6})Z$/,
  filterKey = (filters: AlertFilters) => ({
    nodeId: filters.nodeId ?? null,
    status: filters.status ?? null,
    from: filters.from?.toISOString() ?? null,
    to: filters.to?.toISOString() ?? null,
  }),
  toMicrosUtc = (date: Date) =>
    date.toISOString().replace(/(?<milliseconds>\.\d{3})Z$/, "$<milliseconds>000Z");

// oxlint-disable-next-line one-var -- Cursor timestamp validation is a private parsing helper.
const isCanonicalCursorTimestamp = (value: string): boolean => {
    const match = cursorTimestampPattern.exec(value);
    if (!match) {
      return false;
    }
    // oxlint-disable-next-line one-var -- Parse date components before validating UTC calendar ranges.
    const parts = Object.values(match.groups ?? {}).map(Number) as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ],
      [year, month, day, hour, minute, second] = parts,
      date = new Date(0);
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
  isUuid = (value: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

// oxlint-disable-next-line one-var -- Export the cursor encoder as a standalone module API.
export const encodeAlertCursor = (filters: AlertFilters, cursor: AlertCursor) =>
  Buffer.from(
    JSON.stringify({
      v: AlertsConstants.cursorVersion,
      ...filterKey(filters),
      createdAt: cursor.createdAt,
      id: cursor.id,
    }),
  ).toString("base64url");

// oxlint-disable-next-line one-var -- Export the cursor decoder as a standalone module API.
export const decodeAlertCursor = (
  value: string | undefined,
  filters: AlertFilters,
): AlertCursor | undefined | null => {
  if (value === undefined) {
    return undefined;
  }
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
      return null;
    }
    const raw = Buffer.from(value, "base64url");
    if (raw.toString("base64url") !== value) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Parse untrusted cursor JSON only after validating its encoding.
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Cursor payload validation requires the normalized filter key.
    const fields = parsed as Record<string, unknown>,
      expected = filterKey(filters);
    if (
      fields.v !== AlertsConstants.cursorVersion ||
      fields.nodeId !== expected.nodeId ||
      fields.status !== expected.status ||
      fields.from !== expected.from ||
      fields.to !== expected.to ||
      typeof fields.createdAt !== "string" ||
      !isCanonicalCursorTimestamp(fields.createdAt) ||
      typeof fields.id !== "string" ||
      !isUuid(fields.id)
    ) {
      return null;
    }
    // oxlint-disable-next-line one-var -- Normalize both bounds before comparing canonical timestamp strings.
    const from = filters.from ? toMicrosUtc(filters.from) : undefined,
      to = filters.to ? toMicrosUtc(filters.to) : undefined;
    if (
      (from !== undefined && fields.createdAt < from) ||
      (to !== undefined && fields.createdAt >= to)
    ) {
      return null;
    }
    return { createdAt: fields.createdAt, id: fields.id };
  } catch {
    return null;
  }
};

export class AlertsService {
  constructor(
    private readonly repository: AlertsRepository,
    private readonly postCommit?: PostCommitEmitter,
  ) {}

  async list(
    filters: AlertFilters,
    limit: number,
    options: { cursor?: AlertCursor; actor?: AlertActor } = {},
  ): Promise<AlertsPage> {
    const rows = await this.repository.list({
        ...filters,
        limit: limit + 1,
        ...(options.cursor ? { cursor: options.cursor } : {}),
        ...(options.actor?.role === "user" ? { userId: options.actor.id } : {}),
      }),
      hasMore = rows.length > limit,
      items = hasMore ? rows.slice(0, limit) : rows,
      last = items.at(-1);
    return {
      items,
      next_cursor:
        hasMore && last
          ? encodeAlertCursor(filters, { createdAt: last.cursorCreatedAt, id: last.id })
          : null,
    };
  }

  async acknowledge(
    id: string,
    actor: AlertActor | string,
    role: AlertActor["role"] = "admin",
  ): Promise<{ kind: "ok"; alert: Alert } | { kind: "missing" } | { kind: "resolved" }> {
    const result = await this.repository.acknowledge(
      id,
      typeof actor === "string" ? { id: actor, role } : actor,
    );
    if (!result) {
      return { kind: "missing" };
    }
    if (result.alert.status === "resolved") {
      return { kind: "resolved" };
    }
    if (result.changed) {
      if (result.alert.acknowledgedAt) {
        emitPostCommit(this.postCommit, {
          type: "alert.acknowledged",
          occurredAt: result.alert.acknowledgedAt,
          alert: { ...result.alert, status: "ack" },
        });
      }
    }
    return { kind: "ok", alert: result.alert };
  }
}
