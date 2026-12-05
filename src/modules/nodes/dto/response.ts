import { t } from "elysia";

export namespace NodesResponseDto {
  export const Error = t.Object({ error: t.String() });
  // oxlint-disable-next-line one-var -- DTO schemas have distinct meanings and are used separately by routes.
  export const Reading = t.Object({
    id: t.String(),
    nodeId: t.String(),
    temperature: t.Number(),
    humidity: t.Number(),
    gas: t.Number(),
    fan: t.Number(),
    buzzer: t.Number(),
    mode: t.String(),
    state: t.String(),
    sensorOk: t.Boolean(),
    rssi: t.Number(),
    uptime: t.Number(),
    receivedAt: t.String(),
  });
  // oxlint-disable-next-line one-var -- DTO schemas have distinct meanings and are used separately by routes.
  export const ReadingsPage = t.Object({
    items: t.Array(Reading),
    next_cursor: t.Union([t.String(), t.Null()]),
  });
}
