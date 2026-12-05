import { t } from "elysia";
import { parseUtcIsoDateTime } from "../../nodes/utc-cursor.ts";
import type { AlertStatus } from "../repository.ts";

export namespace AlertsRequestDto {
  export class InvalidUtcDateTime extends Error {}

  const UtcDateTime = t
    .Transform(
      t.String({
        format: "date-time",
        pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$",
      }),
    )
    .Decode((value) => {
      const date = parseUtcIsoDateTime(value);
      if (!date) {
        throw new InvalidUtcDateTime();
      }
      return date;
    })
    .Encode((value) => value.toISOString());

  // oxlint-disable-next-line one-var -- Export route schemas as separately named DTO contracts.
  export const ListQuery = t.Object({
    node_id: t.Optional(t.String({ minLength: 1, maxLength: 128 })),
    status: t.Optional(t.Union([t.Literal("open"), t.Literal("ack"), t.Literal("resolved")])),
    from: t.Optional(UtcDateTime),
    to: t.Optional(UtcDateTime),
    limit: t.Optional(t.String({ pattern: "^[0-9]+$" })),
    cursor: t.Optional(t.String({ minLength: 1, maxLength: 2048 })),
  });

  // oxlint-disable-next-line one-var -- Export route schemas as separately named DTO contracts.
  export const AlertParams = t.Object({
    id: t.String({ format: "uuid" }),
  });

  export type Status = AlertStatus;
}
