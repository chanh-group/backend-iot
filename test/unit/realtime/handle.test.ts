import { describe, expect, it } from "bun:test";
import {
  attachRealtimeSocket,
  authenticateNativeRealtimeRequest,
  authenticateRealtimeRequest,
  createRealtimeAdapter,
  createRealtimeHub,
  type RealtimeActor,
  type RealtimeEvent,
  type RealtimeLogger,
  type RealtimeSocket,
} from "../../../src/modules/realtime/handle.ts";

const quietLogger: RealtimeLogger = {
    info: () => {},
    warn: () => {},
    error: () => {},
  },
  captureLogger = (events: string[]): RealtimeLogger => ({
    info: (fields) => events.push(String(fields.event)),
    warn: (fields) => events.push(String(fields.event)),
    error: (fields) => events.push(String(fields.event)),
  }),
  reading: RealtimeEvent = {
    type: "reading",
    data: {
      node_id: "node-1",
      temperature: 25,
      humidity: 40,
      gas: 500,
      created_at: "2026-12-06T12:00:00.000Z",
    },
  },
  actor: RealtimeActor = { id: "user-1", role: "user" },
  setup = (
    overrides: {
      currentSession?: (token: string) => Promise<RealtimeActor | null>;
      canReadNode?: (user: RealtimeActor, nodeId: string) => Promise<boolean>;
      maxClients?: number;
      logger?: RealtimeLogger;
    } = {},
  ) =>
    createRealtimeHub({
      currentSession: overrides.currentSession ?? (async () => actor),
      canReadNode: overrides.canReadNode ?? (async () => true),
      maxClients: overrides.maxClients,
      logger: overrides.logger ?? quietLogger,
    });

class Socket implements RealtimeSocket {
  readyState = 1;
  messages: string[] = [];
  closed: { code?: number; reason?: string } | undefined;
  sendResult = 12;

  send(message: string) {
    this.messages.push(message);
    return this.sendResult;
  }

  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
}

describe("realtime adapter", () => {
  it("runs handshake, socket, message, and close hooks", async () => {
    const adapter = createRealtimeAdapter({
        origin: "https://iot.example",
        secure: true,
        currentSession: async () => actor,
        canReadNode: async () => true,
        logger: quietLogger,
      }),
      hooks = adapter.routes.routes[0]!.hooks.websocket,
      request = new Request("https://iot.example/ws", {
        headers: {
          origin: "https://iot.example",
          cookie: `__Host-session=${"a".repeat(43)}`,
        },
      }),
      status = (code: number, body: unknown) => ({ code, body }),
      context = { request, set: { status: 200 }, status },
      deniedContext = {
        request: new Request("https://iot.example/ws", { headers: { origin: "null" } }),
        set: { status: 200 },
        status,
      },
      socket = Object.assign(new Socket(), { data: { request } });

    expect(await Reflect.apply(hooks.beforeHandle!, undefined, [deniedContext])).toEqual({
      code: 403,
      body: { error: "forbidden" },
    });
    expect(deniedContext.set.status).toBe(403);
    await Reflect.apply(hooks.beforeHandle!, undefined, [context]);
    Reflect.apply(hooks.open!, undefined, [socket]);
    expect(adapter.hub.size).toBe(1);
    Reflect.apply(hooks.message!, undefined, [socket, "subscribe"]);
    expect(socket.closed?.code).toBe(1008);
    Reflect.apply(hooks.close!, undefined, [socket]);
    expect(adapter.hub.size).toBe(0);
  });

  it("runs the native route hooks and rejects session-store failures before upgrade", async () => {
    const adapter = createRealtimeAdapter({
        origin: "https://iot.example",
        secure: true,
        currentSession: async () => actor,
        canReadNode: async () => true,
        logger: quietLogger,
      }),
      hooks = adapter.routes.routes[1]!.hooks.websocket,
      request = new Request("https://iot.example/ws/native", {
        headers: { authorization: `Bearer ${"a".repeat(43)}` },
      }),
      status = (code: number, body: unknown) => ({ code, body }),
      context = { request, set: { status: 200 }, status },
      socket = Object.assign(new Socket(), { data: { request } });
    await Reflect.apply(hooks.beforeHandle!, undefined, [context]);
    Reflect.apply(hooks.open!, undefined, [socket]);
    expect(adapter.hub.size).toBe(1);
    Reflect.apply(hooks.close!, undefined, [socket]);
    expect(adapter.hub.size).toBe(0);

    // oxlint-disable-next-line one-var -- Keep the simulated storage failure setup separate from the successful socket case.
    const failed = createRealtimeAdapter({
        origin: "https://iot.example",
        secure: true,
        currentSession: async () => {
          throw new Error("database unavailable");
        },
        canReadNode: async () => true,
        logger: quietLogger,
      }),
      failedHooks = failed.routes.routes[1]!.hooks.websocket,
      failedContext = {
        request,
        set: { status: 200 },
        status,
      };
    expect(await Reflect.apply(failedHooks.beforeHandle!, undefined, [failedContext])).toEqual({
      code: 503,
      body: { error: "unavailable" },
    });
    expect(failedContext.set.status).toBe(503);
  });

  it("exposes the Elysia routes and a publish hub for parent wiring", () => {
    const adapter = createRealtimeAdapter({
      origin: "https://iot.example",
      secure: true,
      currentSession: async () => actor,
      canReadNode: async () => true,
      logger: quietLogger,
    });

    expect(adapter.routes.routes.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: "WS", path: "/ws" },
      { method: "WS", path: "/ws/native" },
    ]);
    expect(adapter.hub.size).toBe(0);
  });
});

describe("realtime handshake", () => {
  it("authenticates native handshakes only with a valid Bearer session and no Origin", async () => {
    const request = (headers: Record<string, string> = {}) =>
        new Request("https://iot.example/ws/native", { headers }),
      currentSession = async (token: string) => (token === "a".repeat(43) ? actor : null);
    expect(
      await authenticateNativeRealtimeRequest(
        request({ authorization: `Bearer ${"a".repeat(43)}` }),
        { currentSession },
      ),
    ).toEqual({ kind: "authenticated", token: "a".repeat(43) });
    expect(
      await authenticateNativeRealtimeRequest(
        request({ authorization: `Bearer ${"a".repeat(43)}`, origin: "https://iot.example" }),
        { currentSession },
      ),
    ).toEqual({ kind: "rejected", status: 403 });
    expect(
      await authenticateNativeRealtimeRequest(
        request({ authorization: `Bearer ${"a".repeat(43)}`, cookie: "session=ambiguous" }),
        { currentSession },
      ),
    ).toEqual({ kind: "rejected", status: 403 });
    expect(
      await authenticateNativeRealtimeRequest(request({ authorization: "Bearer invalid" }), {
        currentSession,
      }),
    ).toEqual({ kind: "rejected", status: 401 });
    expect(
      await authenticateNativeRealtimeRequest(
        request({ authorization: `Bearer ${"b".repeat(43)}` }),
        { currentSession },
      ),
    ).toEqual({ kind: "rejected", status: 401 });
  });
  const dependencies = {
    origin: "https://iot.example",
    secure: true,
    currentSession: async (token: string) => (token === "a".repeat(43) ? actor : null),
    canReadNode: async () => true,
    logger: quietLogger,
  };

  it("logs unavailable session storage and rejects the handshake before upgrade", async () => {
    const events: string[] = [],
      response = await authenticateRealtimeRequest(
        new Request("https://iot.example/ws", {
          headers: {
            origin: "https://iot.example",
            cookie: `__Host-session=${"a".repeat(43)}`,
          },
        }),
        {
          ...dependencies,
          currentSession: async () => {
            throw new Error("private database details");
          },
          logger: captureLogger(events),
        },
      );

    expect(response).toEqual({ kind: "rejected", status: 503 });
    expect(events).toEqual(["realtime.handshake.session_check_failed"]);
  });

  it("uses structured fallback logging when no logger is injected", async () => {
    await authenticateRealtimeRequest(
      new Request("https://iot.example/ws", { headers: { origin: "https://evil.example" } }),
      { origin: "https://iot.example", secure: true, currentSession: async () => actor },
    );
    await authenticateRealtimeRequest(
      new Request("https://iot.example/ws", {
        headers: {
          origin: "https://iot.example",
          cookie: `__Host-session=${"a".repeat(43)}`,
        },
      }),
      {
        origin: "https://iot.example",
        secure: true,
        currentSession: async () => {
          throw new Error("private database details");
        },
      },
    );
    const hub = createRealtimeHub({
        currentSession: async () => actor,
        canReadNode: async () => true,
      }),
      socket = new Socket();
    hub.attach(socket, "a".repeat(43));
    hub.detach(socket);
  });

  it("requires an exact browser Origin and an active server-side session cookie", async () => {
    const request = (origin: string | null, cookie?: string) =>
      new Request("https://iot.example/ws", {
        headers: {
          ...(origin === null ? {} : { origin }),
          ...(cookie ? { cookie } : {}),
        },
      });

    expect(
      await authenticateRealtimeRequest(request("https://evil.example"), dependencies),
    ).toEqual({
      kind: "rejected",
      status: 403,
    });
    expect(await authenticateRealtimeRequest(request(null), dependencies)).toEqual({
      kind: "rejected",
      status: 403,
    });
    expect(await authenticateRealtimeRequest(request("https://iot.example"), dependencies)).toEqual(
      {
        kind: "rejected",
        status: 401,
      },
    );
    expect(
      await authenticateRealtimeRequest(
        request("https://iot.example", `__Host-session=${"b".repeat(43)}`),
        dependencies,
      ),
    ).toEqual({ kind: "rejected", status: 401 });
    expect(
      await authenticateRealtimeRequest(
        request("https://iot.example", `__Host-session=${"a".repeat(43)}`),
        dependencies,
      ),
    ).toEqual({ kind: "authenticated", token: "a".repeat(43) });
  });

  it("rejects an unauthenticated socket before adding it to the hub", () => {
    const socket = new Socket(),
      hub = setup();
    expect(attachRealtimeSocket(socket, undefined, hub)).toBe(false);
    expect(socket.closed).toEqual({ code: 1008, reason: "unauthorized" });
    expect(hub.size).toBe(0);
  });
});

describe("realtime hub", () => {
  it("attaches a client and sends only authorized node events", async () => {
    const socket = new Socket(),
      events: string[] = [],
      hub = setup({
        canReadNode: async (_user, nodeId) => nodeId === "node-1",
        logger: captureLogger(events),
      });

    expect(hub.attach(socket, "a".repeat(43))).toBe(true);
    await hub.publish(reading);

    expect(hub.size).toBe(1);
    expect(socket.messages).toEqual([JSON.stringify(reading)]);
    hub.detach(socket);
    expect(hub.size).toBe(0);
    expect(events).toEqual(["realtime.client.opened", "realtime.client.closed"]);
  });

  it("does not send after logout while an ACL check is in flight", async () => {
    const socket = new Socket(),
      events: string[] = [],
      state = {
        active: true,
        markAclStarted: () => {},
        releaseAcl: (_allowed: boolean) => {},
      },
      aclStarted = new Promise<void>((resolve) => (state.markAclStarted = resolve)),
      aclResult = new Promise<boolean>((resolve) => (state.releaseAcl = resolve)),
      hub = setup({
        currentSession: async () => (state.active ? actor : null),
        canReadNode: async () => {
          state.markAclStarted();
          return aclResult;
        },
        logger: captureLogger(events),
      });
    hub.attach(socket, "a".repeat(43));
    // oxlint-disable-next-line one-var -- Publish must begin only after the socket is registered.
    const publishing = hub.publish(reading);
    await aclStarted;
    state.active = false;
    state.releaseAcl(true);
    await publishing;

    expect(socket.messages).toHaveLength(0);
    expect(socket.closed?.code).toBe(1008);
    expect(events).toContain("realtime.publish.session_changed");
  });

  it("rechecks the session and closes revoked or disabled sessions without sending", async () => {
    const socket = new Socket(),
      hub = setup({ currentSession: async () => null });
    hub.attach(socket, "a".repeat(43));

    await hub.publish(reading);

    expect(socket.messages).toHaveLength(0);
    expect(socket.closed).toEqual({ code: 1008, reason: "session expired" });
    expect(hub.size).toBe(0);
  });

  it("checks session and node access again for every event, including alerts", async () => {
    const socket = new Socket(),
      checks = { session: 0, permission: 0 },
      hub = setup({
        currentSession: async () => {
          checks.session += 1;
          return actor;
        },
        canReadNode: async (_user, nodeId) => {
          checks.permission += 1;
          return nodeId === "node-1";
        },
      });
    hub.attach(socket, "a".repeat(43));
    await hub.publish({
      type: "alert",
      data: {
        id: "alert-1",
        node_id: "node-1",
        type: "high_temp",
        status: "open",
        created_at: "2026-12-06T12:00:00.000Z",
      },
    });
    await hub.publish(reading);

    expect(checks.session).toBe(4);
    expect(checks.permission).toBe(2);
    expect(socket.messages).toHaveLength(2);
  });

  it("does not send events for nodes the current user cannot read", async () => {
    const socket = new Socket(),
      hub = setup({ canReadNode: async () => false });
    hub.attach(socket, "a".repeat(43));

    await hub.publish(reading);

    expect(socket.messages).toHaveLength(0);
    expect(socket.closed).toBeUndefined();
  });

  it("rejects clients over the configured bound and malformed session tokens", () => {
    const first = new Socket(),
      excess = new Socket(),
      malformed = new Socket(),
      hub = setup({ maxClients: 1 });

    expect(hub.attach(first, "a".repeat(43))).toBe(true);
    expect(hub.attach(excess, "b".repeat(43))).toBe(false);
    expect(hub.attach(malformed, "short")).toBe(false);
    expect(excess.closed?.code).toBe(1013);
    expect(malformed.closed?.code).toBe(1013);
    expect(hub.size).toBe(1);
  });

  it("logs socket send failures without leaking the thrown error", async () => {
    const socket = new Socket(),
      events: string[] = [],
      hub = setup({ logger: captureLogger(events) });
    socket.send = () => {
      throw new Error("private socket details");
    };
    hub.attach(socket, "a".repeat(43));

    await hub.publish(reading);

    expect(socket.closed?.code).toBe(1011);
    expect(events).toContain("realtime.publish.send_failed");
    expect(events.join(" ")).not.toContain("private");
  });

  it("drops and closes clients when Bun reports backpressure", async () => {
    const socket = new Socket(),
      hub = setup();
    socket.sendResult = -1;
    hub.attach(socket, "a".repeat(43));

    await hub.publish(reading);

    expect(socket.closed).toEqual({ code: 1013, reason: "backpressure" });
    expect(hub.size).toBe(0);
  });

  it("logs authorization errors without recording thrown details", async () => {
    const socket = new Socket(),
      events: string[] = [],
      hub = setup({
        canReadNode: async () => {
          throw new Error("private database details");
        },
        logger: captureLogger(events),
      });
    hub.attach(socket, "a".repeat(43));

    await hub.publish(reading);

    expect(socket.messages).toHaveLength(0);
    expect(socket.closed?.code).toBe(1011);
    expect(events).toContain("realtime.publish.acl_check_failed");
    expect(events.join(" ")).not.toContain("private");
  });

  it("removes closed sockets and logs session check errors without thrown details", async () => {
    const disconnected = new Socket(),
      failing = new Socket(),
      events: string[] = [],
      hub = setup({
        currentSession: async () => {
          throw new Error("private database details");
        },
        logger: captureLogger(events),
      });
    disconnected.readyState = 3;
    hub.attach(disconnected, "a".repeat(43));
    hub.attach(failing, "b".repeat(43));

    await hub.publish(reading);

    expect(disconnected.closed).toBeUndefined();
    expect(failing.closed).toEqual({ code: 1011, reason: "realtime authorization unavailable" });
    expect(hub.size).toBe(0);
    expect(events).toContain("realtime.publish.session_check_failed");
    expect(events.join(" ")).not.toContain("private");
  });
});
