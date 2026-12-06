import { describe, expect, it } from "bun:test";
import type { CommandsService } from "../../../src/modules/commands/service.ts";
import { commandsRoutes } from "../../../src/modules/commands/handle.ts";
import { NodesService } from "../../../src/modules/nodes/service.ts";
import type { NodeCommand } from "../../../src/modules/commands/repository.ts";

const command: NodeCommand = {
  id: "086694e1-4216-4aef-9ed7-4548e0ec1a58",
  nodeId: "node-1",
  issuedBy: "actor-1",
  type: "ping",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  publishStatus: "published",
  result: "pending",
  publishedAt: new Date("2026-01-01T00:00:01Z"),
  error: null,
  respondedAt: null,
  ackDeadlineAt: new Date("2026-01-01T00:00:30Z"),
};
// oxlint-disable-next-line one-var -- Keep immutable actor separate from mutable session fixture.
const actor = { id: "actor-1", username: "operator", role: "admin" as const };
let currentActor: typeof actor | { id: string; username: string; role: "user" } | null = actor,
  permitted = true,
  pingCalls = 0;
// oxlint-disable-next-line one-var -- HTTP test fixtures are assembled after mutable auth state.
const auth = {
    current: async () => currentActor,
    hasNodePermission: async () => permitted,
  },
  nodes = new NodesService({
    exists: async (nodeId: string) => nodeId === "node-1",
  } as never),
  service = {
    ping: async () => {
      pingCalls++;
      return command;
    },
    get: async (nodeId: string, id: string) =>
      nodeId === command.nodeId && id === command.id ? command : null,
  } as unknown as CommandsService,
  app = commandsRoutes(service, auth as never, nodes, {
    origin: "https://iot.example",
    secure: true,
  }),
  request = (path: string, method: string, body?: unknown) =>
    app.handle(
      new Request(`https://iot.example${path}`, {
        method,
        headers: {
          cookie: "__Host-session=valid",
          origin: "https://iot.example",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

describe("node mock ping routes", () => {
  it("accepts only ping for an admin and returns persisted state", async () => {
    const response = await request("/api/nodes/node-1/commands", "POST", { type: "ping" });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      command: {
        command_id: command.id,
        node_id: "node-1",
        type: "ping",
        publish_status: "published",
        result: "pending",
      },
    });
    expect(pingCalls).toBe(1);
  });

  it("returns 404 for inaccessible and unknown nodes", async () => {
    currentActor = { id: "user-1", username: "user", role: "user" };
    permitted = false;
    const inaccessible = await request("/api/nodes/node-1/commands", "POST", { type: "ping" }),
      unknown = await request("/api/nodes/unknown/commands", "POST", { type: "ping" });
    expect(inaccessible.status).toBe(404);
    expect(unknown.status).toBe(404);
    currentActor = actor;
    permitted = true;
  });

  it("validates command payload and node identifiers", async () => {
    const payload = await request("/api/nodes/node-1/commands", "POST", { type: "fan_on" }),
      nodeId = await request("/api/nodes/bad%2Bnode/commands", "POST", { type: "ping" });
    expect(payload.status).toBe(400);
    expect(nodeId.status).toBe(400);
  });

  it("reads only the command matching both node and ID", async () => {
    const visible = await request(`/api/nodes/node-1/commands/${command.id}`, "GET"),
      crossNode = await request(`/api/nodes/other/commands/${command.id}`, "GET");
    expect(visible.status).toBe(200);
    expect(crossNode.status).toBe(404);
  });
});
