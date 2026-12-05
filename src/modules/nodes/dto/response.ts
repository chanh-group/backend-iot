import { t } from "elysia";

export namespace NodesResponseDto {
  export const Error = t.Object({ error: t.String() });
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
  export const ReadingsPage = t.Object({
    items: t.Array(Reading),
    next_cursor: t.Union([t.String(), t.Null()]),
  });
}
