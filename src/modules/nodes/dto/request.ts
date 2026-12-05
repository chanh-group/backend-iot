import { t } from "elysia";

export namespace NodesRequestDto {
  export const NodeParams = t.Object({
    id: t.String({ minLength: 1, maxLength: 128 }),
  });

  const UtcDateTime = t.String({
    format: "date-time",
    pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$",
    error: "Expected UTC ISO 8601 datetime",
  });

  export const ReadingsQuery = t.Object({
    from: UtcDateTime,
    to: UtcDateTime,
    limit: t.Optional(t.String({ pattern: "^[0-9]+$" })),
    cursor: t.Optional(t.String({ minLength: 1, maxLength: 2048 })),
  });
}
