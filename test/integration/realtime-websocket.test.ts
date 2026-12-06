import { connect } from "node:net";
import { afterEach, describe, expect, it } from "bun:test";
import { createRealtimeAdapter, type RealtimeActor } from "../../src/modules/realtime/handle.ts";

const actor: RealtimeActor = { id: "user-1", role: "user" },
  origin = "http://localhost";

let adapter: ReturnType<typeof createRealtimeAdapter> | undefined;

afterEach(() => {
  adapter?.routes.server?.stop(true);
  adapter = undefined;
});

// oxlint-disable-next-line one-var -- The local socket lifecycle is isolated to this handshake helper.
const handshakeStatus = (headers: string) =>
  new Promise<number>((resolve, reject) => {
    const state = { response: "", socket: connect(adapter!.routes.server!.port!, "127.0.0.1") };
    state.socket.setTimeout(2000, () => reject(new Error("WebSocket handshake timed out")));
    state.socket.on("connect", () => state.socket.write(headers));
    state.socket.on("data", (chunk) => {
      state.response += chunk.toString();
      if (state.response.includes("\r\n\r\n")) {
        const status = Number(state.response.split("\r\n", 1)[0]?.split(" ")[1]);
        state.socket.destroy();
        resolve(status);
      }
    });
    state.socket.on("error", reject);
  });

describe("realtime websocket handshake integration", () => {
  it("accepts a live Bun WebSocket with Cookie and Origin headers and publishes only ACL-authorized nodes", async () => {
    const token = "a".repeat(43),
      permissionChecks: string[] = [];
    adapter = createRealtimeAdapter({
      origin,
      secure: false,
      currentSession: async (session) => (session === token ? actor : null),
      canReadNode: async (_user, nodeId) => {
        permissionChecks.push(nodeId);
        return nodeId === "node-allowed";
      },
    });
    adapter.routes.listen(0);
    // oxlint-disable-next-line one-var -- The live socket must exist before its lifecycle promise can be registered.
    const socket = new WebSocket(`ws://127.0.0.1:${adapter.routes.server!.port}/ws`, {
      headers: { Cookie: `session=${token}`, Origin: origin },
    });
    // oxlint-disable-next-line one-var -- Awaiting open separates connection setup from event assertions.
    const opened = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("WebSocket connection timed out")), 2000);
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timeout);
          reject(new Error("WebSocket connection failed"));
        },
        { once: true },
      );
    });
    await opened;

    // oxlint-disable-next-line one-var -- Register the receiver before publishing events.
    const received = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("WebSocket event timed out")), 2000);
      socket.addEventListener(
        "message",
        (event) => {
          clearTimeout(timeout);
          resolve(String(event.data));
        },
        { once: true },
      );
    });
    await adapter.hub.publish({
      type: "reading",
      data: {
        node_id: "node-denied",
        temperature: 24,
        humidity: 40,
        gas: 500,
        created_at: "2026-12-06T12:00:00.000Z",
      },
    });
    // oxlint-disable-next-line one-var -- Assert the denied publish completes before constructing the allowed event.
    const allowedEvent = {
      type: "reading" as const,
      data: {
        node_id: "node-allowed",
        temperature: 25,
        humidity: 41,
        gas: 501,
        created_at: "2026-12-06T12:00:01.000Z",
      },
    };
    await adapter.hub.publish(allowedEvent);

    expect(JSON.parse(await received)).toEqual(allowedEvent);
    expect(permissionChecks).toEqual(["node-denied", "node-allowed"]);
    socket.close();
  });

  it("accepts native Bearer authentication without Origin/Cookie and rejects mixed native handshakes", async () => {
    const token = "n".repeat(43);
    adapter = createRealtimeAdapter({
      origin,
      secure: false,
      currentSession: async (session) => (session === token ? actor : null),
      canReadNode: async () => true,
    });
    adapter.routes.listen(0);
    // oxlint-disable-next-line one-var -- Build the raw HTTP handshake after the local listener is started.
    const host = `127.0.0.1:${adapter.routes.server!.port}`,
      request = (authorization: string, requestOrigin?: string, cookie?: string) =>
        `GET /ws/native HTTP/1.1\r\nHost: ${host}\r\n${requestOrigin ? `Origin: ${requestOrigin}\r\n` : ""}${cookie ? `Cookie: ${cookie}\r\n` : ""}Authorization: ${authorization}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;
    expect(await handshakeStatus(request(`Bearer ${token}`))).toBe(101);
    expect(await handshakeStatus(request(`Bearer ${token}`, origin))).toBe(403);
    expect(await handshakeStatus(request(`Bearer ${token}`, undefined, `session=${token}`))).toBe(
      403,
    );
  });

  it("rejects a disallowed Origin and a missing session before upgrade on a local Elysia server", async () => {
    adapter = createRealtimeAdapter({
      origin,
      secure: false,
      currentSession: async () => actor,
      canReadNode: async () => true,
    });
    adapter.routes.listen(0);
    const host = `127.0.0.1:${adapter.routes.server!.port}`,
      request = (requestOrigin: string, cookie = "") =>
        `GET /ws HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${requestOrigin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`;

    expect(await handshakeStatus(request("http://evil.local", `session=${"a".repeat(43)}`))).toBe(
      403,
    );
    expect(await handshakeStatus(request(origin))).toBe(401);
  });
});
