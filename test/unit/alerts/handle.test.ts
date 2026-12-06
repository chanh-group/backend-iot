import { describe, expect, test } from "bun:test";
import { alertsRoutes } from "../../../src/modules/alerts/handle.ts";
import { AlertsService } from "../../../src/modules/alerts/service.ts";
import type { AlertsRepository } from "../../../src/modules/alerts/repository.ts";

const item = {
  id: "00000000-0000-4000-8000-000000000001",
  nodeId: "n1",
  type: "humidity_high",
  value: 90,
  status: "open",
  createdAt: new Date("2026-01-01T12:00:00.000Z"),
  cursorCreatedAt: "2026-01-01T12:00:00.000123Z",
  acknowledgedAt: null,
  acknowledgedBy: null,
  resolvedAt: null,
};
let user: unknown = { id: "admin-1", role: "admin" },
  ackResult: "ok" | "missing" | "resolved" = "ok",
  listInput: unknown,
  ackActor: unknown;
// oxlint-disable-next-line one-var -- Test dependencies and request helpers share the route fixture scope.
const auth = {
    current: async (token?: string) => (token === "valid" ? user : null),
  },
  service = new AlertsService({
    list: async (input: Parameters<AlertsRepository["list"]>[0]) => {
      listInput = input;
      return [item];
    },
    acknowledge: async (_id: string, actor: { id: string; role: string }) => {
      ackActor = actor;
      return ackResult === "missing"
        ? null
        : {
            alert: { ...item, status: ackResult === "resolved" ? "resolved" : "ack" },
            changed: ackResult === "ok",
          };
    },
  } as never),
  app = alertsRoutes(service, auth as never, { origin: "https://iot.example", secure: true }),
  get = (path: string, token?: string) =>
    app.handle(
      new Request(`https://iot.example${path}`, {
        headers: token ? { cookie: `__Host-session=${token}` } : {},
      }),
    ),
  acknowledge = (token?: string, origin = "https://iot.example") =>
    app.handle(
      new Request(`https://iot.example/api/alerts/${item.id}/ack`, {
        method: "PATCH",
        headers: {
          ...(token ? { cookie: `__Host-session=${token}` } : {}),
          origin,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );

describe("alert HTTP routes", () => {
  test("requires authentication and delegates user scoping to the alert repository", async () => {
    expect((await get("/api/alerts")).status).toBe(401);
    expect((await acknowledge()).status).toBe(401);
    user = { id: "user-1", role: "user" };
    expect((await get("/api/alerts", "valid")).status).toBe(200);
    expect(listInput).toMatchObject({ userId: "user-1" });
    expect((await acknowledge("valid")).status).toBe(200);
    expect(ackActor).toEqual({ id: "user-1", role: "user" });
    user = { id: "admin-1", role: "admin" };
  });

  test("validates list filters and normalizes them for pagination", async () => {
    const response = await get(
      "/api/alerts?node_id=n1&status=open&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&limit=1",
      "valid",
    );
    expect(response.status).toBe(200);
    expect(listInput).toMatchObject({
      nodeId: "n1",
      status: "open",
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2026-01-02T00:00:00.000Z"),
      limit: 2,
    });
    expect(
      ((await response.json()) as { items: Record<string, unknown>[] }).items[0],
    ).toMatchObject({
      node_id: "n1",
      created_at: "2026-01-01T12:00:00.000123Z",
    });
    expect((await get("/api/alerts?status=unknown", "valid")).status).toBe(400);
    expect((await get("/api/alerts?limit=501", "valid")).status).toBe(400);
    expect(
      (await get("/api/alerts?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z", "valid")).status,
    ).toBe(400);
    expect((await get("/api/alerts?from=2026-02-30T00:00:00Z", "valid")).status).toBe(400);
  });

  test("maps acknowledgement success, missing, resolved, and cross-site requests", async () => {
    const success = await acknowledge("valid");
    expect(success.status).toBe(200);
    expect(await success.json()).toMatchObject({ status: "ack", acknowledged_by: null });
    ackResult = "missing";
    expect((await acknowledge("valid")).status).toBe(404);
    ackResult = "resolved";
    expect((await acknowledge("valid")).status).toBe(409);
    expect((await acknowledge("valid", "https://evil.example")).status).toBe(403);
    ackResult = "ok";
  });
});
