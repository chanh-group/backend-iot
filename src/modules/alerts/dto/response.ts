import { t } from "elysia";

export namespace AlertsResponseDto {
  export const Error = t.Object({ error: t.String() });
  // oxlint-disable-next-line one-var -- Export response schemas as separately named DTO contracts.
  export const Alert = t.Object({
    id: t.String(),
    node_id: t.String(),
    type: t.String(),
    value: t.Number(),
    status: t.String(),
    created_at: t.String(),
    acknowledged_at: t.Union([t.String(), t.Null()]),
    acknowledged_by: t.Union([t.String(), t.Null()]),
    resolved_at: t.Union([t.String(), t.Null()]),
  });
  // oxlint-disable-next-line one-var -- Export response schemas as separately named DTO contracts.
  export const List = t.Object({
    items: t.Array(Alert),
    next_cursor: t.Union([t.String(), t.Null()]),
  });
}
