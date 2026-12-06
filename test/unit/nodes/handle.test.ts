import { describe, expect, test } from "bun:test";
import { nodesRoutes } from "../../../src/modules/nodes/handle.ts";
import { NodesService } from "../../../src/modules/nodes/service.ts";
import { Value } from "@sinclair/typebox/value";
import { NodesRequestDto } from "../../../src/modules/nodes/dto/request.ts";

const reading = {
  id: 9007199254740993n,
  nodeId: "n1",
  receivedAt: "2026-01-01T12:00:00.000500Z",
  temperature: 21,
  humidity: 50,
  gas: 10,
  fan: 0,
  buzzer: 0,
  mode: "auto",
  state: "NORMAL",
  sensorOk: true,
  rssi: -50,
  uptime: 1,
};
let current: unknown = { id: "a", username: "admin", role: "admin" },
  failAuth = false,
  failList = false,
  activeNode = true,
  latestReading = true,
  includeUnassignedNode = false,
  historyCall: unknown[] = [],
  historyRows: unknown[] = [];
// oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
const permissions = new Map<string, string>(),
  auth = {
    current: async (token?: string) => {
      if (failAuth) {
        throw new Error("auth store unavailable");
      }
      return token === "valid" || token === "b".repeat(43) ? current : null;
    },
    hasNodePermission: async (
      user: { id: string; role: string },
      nodeId: string,
      requested: string,
    ) => {
      const permission = permissions.get(`${user.id}:${nodeId}`);
      return user.role === "admin" || permission === "write" || permission === requested;
    },
  },
  service = new NodesService(
    {
      create: async (input: { nodeId: string; name: string | null; location: string | null }) => ({
        ...input,
        isActive: true,
        lastSeenAt: null,
      }),
      update: async (
        nodeId: string,
        input: { name?: string | null; location?: string | null; isActive?: boolean },
      ) => ({
        nodeId,
        name: input.name ?? null,
        location: input.location ?? null,
        isActive: true,
        lastSeenAt: null,
      }),
      list: async () => {
        if (failList) {
          throw new Error("db secret");
        }
        return [
          {
            nodeId: "n1",
            name: null,
            location: null,
            isActive: true,
            lastSeenAt: new Date(reading.receivedAt),
            latest: reading,
          },
          ...(includeUnassignedNode
            ? [
                {
                  nodeId: "n2",
                  name: "private",
                  location: null,
                  isActive: true,
                  lastSeenAt: new Date(reading.receivedAt),
                  latest: { ...reading, nodeId: "n2", temperature: 99 },
                },
              ]
            : []),
        ];
      },
      latest: async () => (latestReading ? reading : null),
      exists: async () => activeNode,
      history: async (...args: unknown[]) => {
        historyCall = args;
        return historyRows;
      },
    } as never,
    () => true,
  ),
  app = nodesRoutes(service, auth as never, "https://iot.example", true),
  get = (path: string, cookie?: string) =>
    app.handle(
      new Request(`https://iot.example${path}`, {
        headers: cookie ? { cookie: `__Host-session=${cookie}` } : {},
      }),
    );

describe("node HTTP routes", () => {
  test("encodes decoded reading dates as UTC ISO strings", () => {
    expect(
      Value.Encode(NodesRequestDto.ReadingsQuery, {
        from: new Date("2026-01-01T00:00:00Z"),
        to: new Date("2026-01-02T00:00:00Z"),
      }),
    ).toMatchObject({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-02T00:00:00.000Z",
    });
  });

  test("requires a valid session on every route", async () => {
    expect((await get("/api/nodes")).status).toBe(401);
    expect((await get("/api/nodes", "invalid")).status).toBe(401);
    current = { id: "u", username: "user", role: "user" };
    expect((await get("/api/nodes", "valid")).status).toBe(200);
    current = { id: "a", username: "admin", role: "admin" };
    expect((await get("/api/nodes/n1/latest")).status).toBe(401);
    expect(
      (await get("/api/nodes/n1/readings?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z"))
        .status,
    ).toBe(401);
  });

  test("accepts native Bearer reads and mutations only without Origin or cookie ambiguity", async () => {
    const token = "b".repeat(43),
      nativeGet = (path: string, headers: Record<string, string> = {}) =>
        app.handle(new Request(`https://iot.example${path}`, { headers })),
      create = (headers: Record<string, string>) =>
        app.handle(
          new Request("https://iot.example/api/nodes", {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify({ nodeId: "native-node" }),
          }),
        );
    current = { id: "u", username: "user", role: "user" };
    permissions.set("u:n1", "read");
    expect((await nativeGet("/api/nodes", { authorization: `Bearer ${token}` })).status).toBe(200);
    expect(
      (await nativeGet("/api/nodes", { authorization: `Bearer ${"c".repeat(43)}` })).status,
    ).toBe(401);
    expect(
      (await nativeGet("/api/nodes/n1/latest", { authorization: `Bearer ${token}` })).status,
    ).toBe(200);
    expect(
      (
        await nativeGet("/api/nodes", {
          authorization: `Bearer ${token}`,
          origin: "https://iot.example",
        })
      ).status,
    ).toBe(403);
    current = { id: "a", username: "admin", role: "admin" };
    expect((await create({ authorization: `Bearer ${token}` })).status).toBe(201);
    expect(
      (
        await create({
          authorization: `Bearer ${token}`,
          origin: "https://iot.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await create({
          authorization: `Bearer ${token}`,
          cookie: "__Host-session=valid",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await create({
          cookie: "__Host-session=valid",
          origin: "https://iot.example",
        })
      ).status,
    ).toBe(201);
    expect((await create({ cookie: "__Host-session=valid" })).status).toBe(403);
    current = { id: "a", username: "admin", role: "admin" };
    permissions.clear();
  });

  test("filters list and returns the same not-found response for an unassigned node", async () => {
    current = { id: "u", username: "user", role: "user" };
    permissions.set("u:n1", "read");
    includeUnassignedNode = true;
    expect(await (await get("/api/nodes", "valid")).json()).toMatchObject({
      items: [{ nodeId: "n1" }],
    });
    expect((await get("/api/nodes/n2/latest", "valid")).status).toBe(404);
    const deniedHistory = await get(
      "/api/nodes/n2/readings?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z",
      "valid",
    );
    expect(deniedHistory.status).toBe(404);
    expect(await deniedHistory.json()).toEqual({ error: "not_found" });
    permissions.set("u:n1", "write");
    expect((await get("/api/nodes/n1/latest", "valid")).status).toBe(200);
    expect(
      (
        await get(
          "/api/nodes/n1/readings?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z",
          "valid",
        )
      ).status,
    ).toBe(200);
    current = { id: "a", username: "admin", role: "admin" };
    includeUnassignedNode = false;
    permissions.clear();
  });

  test("returns node data and preserves bigint IDs as strings", async () => {
    expect(await (await get("/api/nodes", "valid")).json()).toEqual({
      items: [
        {
          nodeId: "n1",
          name: null,
          location: null,
          isActive: true,
          lastSeenAt: "2026-01-01T12:00:00.000Z",
          freshness: "stale",
          latest: {
            id: "9007199254740993",
            nodeId: "n1",
            temperature: 21,
            humidity: 50,
            gas: 10,
            fan: 0,
            buzzer: 0,
            mode: "auto",
            state: "NORMAL",
            sensorOk: true,
            rssi: -50,
            uptime: 1,
            receivedAt: "2026-01-01T12:00:00.000500Z",
          },
        },
      ],
    });
    const latest = (await (await get("/api/nodes/n1/latest", "valid")).json()) as {
      item: { id: string; receivedAt: string };
    };
    expect(latest.item.id).toBe("9007199254740993");
    expect(latest.item.receivedAt).toBe("2026-01-01T12:00:00.000500Z");
    expect(latest.item).not.toHaveProperty("cursorReceivedAt");
  });

  test("serializes the same microsecond timestamp across list, latest, and history", async () => {
    const list = (await (await get("/api/nodes", "valid")).json()) as {
        items: { latest: Record<string, unknown> }[];
      },
      latest = (await (await get("/api/nodes/n1/latest", "valid")).json()) as {
        item: Record<string, unknown>;
      };
    historyRows = [reading];
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const history = (await (
        await get(
          "/api/nodes/n1/readings?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z",
          "valid",
        )
      ).json()) as { items: Record<string, unknown>[] },
      // oxlint-disable-next-line prefer-destructuring -- Explicit indexing clarifies the selected result position.
      listedNode = list.items[0],
      // oxlint-disable-next-line prefer-destructuring -- Explicit indexing clarifies the selected result position.
      historyItem = history.items[0];
    if (!listedNode || !historyItem) {
      throw new Error("Expected node and history response items");
    }
    for (const dto of [listedNode.latest, latest.item, historyItem]) {
      expect(dto.receivedAt).toBe("2026-01-01T12:00:00.000500Z");
      expect(dto).not.toHaveProperty("cursorReceivedAt");
    }
    historyRows = [];
  });

  test("uses the same not-found response for inactive nodes and absent readings", async () => {
    activeNode = false;
    const inactive = await get("/api/nodes/n1/latest", "valid");
    expect(inactive.status).toBe(404);
    expect(await inactive.json()).toEqual({ error: "not_found" });
    activeNode = true;
    latestReading = false;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const withoutReadings = await get("/api/nodes/n1/latest", "valid");
    expect(withoutReadings.status).toBe(404);
    expect(await withoutReadings.json()).toEqual({ error: "not_found" });
    latestReading = true;
  });

  test("validates required UTC range and limit before calling the service", async () => {
    const base = "/api/nodes/n1/readings?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z";
    expect((await get("/api/nodes/n1/readings?to=2026-01-02T00:00:00Z", "valid")).status).toBe(400);
    expect((await get("/api/nodes/n1/readings?from=2026-01-01T00:00:00Z", "valid")).status).toBe(
      400,
    );
    expect((await get(base.replace("2026-01-02", "2026-01-01"), "valid")).status).toBe(400);
    expect((await get(base.replace("2026-01-02", "2025-12-31"), "valid")).status).toBe(400);
    expect((await get(`${base}&limit=501`, "valid")).status).toBe(400);
    expect((await get(`${base}&limit=1e2`, "valid")).status).toBe(400);
    for (const invalid of [
      "2026-02-30T00:00:00Z",
      "2026-01-01T00:00:00+01:00",
      "2026-01-01T00:00:00.1234Z",
      "not-a-date",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
      const invalidFrom = await get(base.replace("2026-01-01T00:00:00Z", invalid), "valid"),
        // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
        invalidTo = await get(base.replace("2026-01-02T00:00:00Z", invalid), "valid");
      expect(invalidFrom.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
      expect(await invalidFrom.json()).toEqual({ error: "invalid_request" });
      expect(invalidTo.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- Sequential awaits verify polling/order behavior.
      expect(await invalidTo.json()).toEqual({ error: "invalid_request" });
    }
    expect((await get(base, "valid")).status).toBe(200);
    expect(historyCall[3]).toBe(101);
  });

  test("validates microsecond cursors and omits the internal timestamp field", async () => {
    const from = "2026-01-01T00:00:00.000Z",
      to = "2026-01-02T00:00:00.000Z";
    historyRows = [reading, { ...reading, id: 2n, receivedAt: "2026-01-01T12:00:00.000400Z" }];
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const response = await get(`/api/nodes/n1/readings?from=${from}&to=${to}&limit=1`, "valid");
    expect(response.status).toBe(200);
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const body = (await response.json()) as {
      items: Record<string, unknown>[];
      next_cursor: string;
    };
    expect(body.items[0]?.receivedAt).toBe("2026-01-01T12:00:00.000500Z");
    expect(body.items[0]).not.toHaveProperty("cursorReceivedAt");
    expect(body.next_cursor).toBeString();
    expect(historyCall[1]).toEqual(new Date(from));
    expect(historyCall[2]).toEqual(new Date(to));

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const invalidDate = await get(
      `/api/nodes/n1/readings?from=${from}&to=${to}&cursor=${Buffer.from(JSON.stringify({ v: 1, n: "n1", f: new Date(from).toISOString(), t: new Date(to).toISOString(), r: "2026-02-30T00:00:00.000500Z", i: "3" })).toString("base64url")}`,
      "valid",
    );
    expect(invalidDate.status).toBe(400);
    historyRows = [];
  });

  test("rejects invalid cursors and sanitizes authentication and storage errors", async () => {
    const base = "/api/nodes/n1/readings?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z",
      invalid = await get(`${base}&cursor=bad!`, "valid");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_cursor" });
    failAuth = true;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const authError = await get("/api/nodes", "valid");
    expect(authError.status).toBe(500);
    expect(await authError.json()).toEqual({ error: "internal_error" });
    failAuth = false;
    failList = true;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const dbError = await get("/api/nodes", "valid");
    expect(dbError.status).toBe(500);
    expect(await dbError.json()).toEqual({ error: "internal_error" });
    failList = false;
  });
});
