import { t } from "elysia";
import { parseUtcIsoDateTime } from "../utc-cursor.ts";

export namespace NodesRequestDto {
  export const NodeParams = t.Object({
    id: t.String({ minLength: 1, maxLength: 128 }),
  });

  export class InvalidUtcDateTime extends Error {}

  // oxlint-disable-next-line one-var -- Reusable transform is defined separately from exported route schemas.
  const UtcDateTime = t
    .Transform(
      t.String({
        format: "date-time",
        pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$",
        error: "Expected UTC ISO 8601 datetime",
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

  // oxlint-disable-next-line one-var -- Keep query DTO name explicit at the route boundary.
  export const ReadingsQuery = t.Object({
    from: UtcDateTime,
    to: UtcDateTime,
    limit: t.Optional(t.String({ pattern: "^[0-9]+$" })),
    cursor: t.Optional(t.String({ minLength: 1, maxLength: 2048 })),
  });
}
