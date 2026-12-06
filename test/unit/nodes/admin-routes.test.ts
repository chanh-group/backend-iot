import { describe, expect, test } from "bun:test";
import { nodesRoutes } from "../../../src/modules/nodes/handle.ts";
import { NodesService } from "../../../src/modules/nodes/service.ts";

const admin = { id: "admin-1", username: "admin", role: "admin" },
  user = { id: "user-1", username: "user", role: "user" };
let current: typeof admin | typeof user | null = admin,
  existing = true,
  createdInput: unknown,
  updatedInput: unknown;
// oxlint-disable-next-line one-var -- Keep route fixture setup grouped for this focused suite.
const node = {
    nodeId: "node-1",
    name: "Room",
    location: "North",
    isActive: true,
    lastSeenAt: null,
  },
  auth = { current: async () => current },
  service = new NodesService({
    create: async (input: unknown) => {
      createdInput = input;
      return existing ? null : node;
    },
    update: async (_nodeId: string, input: unknown) => {
      updatedInput = input;
      return existing ? node : null;
    },
  } as never),
  app = nodesRoutes(service, auth as never, "https://iot.example", true),
  // oxlint-disable-next-line max-params -- Test helper exposes HTTP request components directly.
  request = (path: string, method: string, body?: unknown, origin = "https://iot.example") =>
    app.handle(
      new Request(`https://iot.example${path}`, {
        method,
        headers: {
          cookie: "__Host-session=valid",
          origin,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

describe("node administration routes", () => {
  test("creates a node with null metadata defaults and returns the created node", async () => {
    existing = false;
    const response = await request("/api/nodes", "POST", { nodeId: "node-1" });

    expect(response.status).toBe(201);
    expect(createdInput).toEqual({ nodeId: "node-1", name: null, location: null });
    expect(await response.json()).toEqual({ item: node });
  });

  test("returns conflict when the node ID is already registered", async () => {
    existing = true;
    const response = await request("/api/nodes", "POST", { nodeId: "node-1" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "conflict" });
  });

  test("rejects MQTT topic separators and wildcards but accepts other segment characters", async () => {
    const invalidResponses = await Promise.all(
      ["bad/id", "bad+id", "bad#id", "bad\u0000id"].map((nodeId) =>
        request("/api/nodes", "POST", { nodeId }),
      ),
    );
    expect(invalidResponses.map((response) => response.status)).toEqual([400, 400, 400, 400]);

    existing = false;
    // oxlint-disable-next-line one-var -- Keep the request act after the fixture state change.
    const response = await request("/api/nodes", "POST", { nodeId: "zone A.é:02" });
    expect(response.status).toBe(201);
    expect(createdInput).toMatchObject({ nodeId: "zone A.é:02" });
    existing = true;
  });

  test("updates metadata and active state without dropping omitted fields", async () => {
    const response = await request("/api/nodes/node-1", "PATCH", {
      name: null,
      isActive: false,
    });
    expect(response.status).toBe(200);
    expect(updatedInput).toEqual({ name: null, isActive: false });
    expect(await response.json()).toEqual({ item: node });
  });

  test("rejects empty/invalid updates and returns not found for absent nodes", async () => {
    expect((await request("/api/nodes/node-1", "PATCH", {})).status).toBe(400);
    expect((await request("/api/nodes/node-1", "PATCH", { isActive: "false" })).status).toBe(400);
    expect((await request("/api/nodes/bad%2Bid", "PATCH", { isActive: false })).status).toBe(400);
    expect((await request("/api/nodes/bad%23id", "PATCH", { isActive: false })).status).toBe(400);
    existing = false;
    const response = await request("/api/nodes/node-1", "PATCH", { isActive: false });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  test("requires an admin session and same-origin JSON for writes", async () => {
    current = user;
    expect((await request("/api/nodes", "POST", { nodeId: "node-1" })).status).toBe(403);
    current = admin;
    expect(
      (await request("/api/nodes", "POST", { nodeId: "node-1" }, "https://evil.example")).status,
    ).toBe(403);
    current = null;
    expect((await request("/api/nodes/node-1", "PATCH", { isActive: false })).status).toBe(401);
    current = admin;
  });
});
