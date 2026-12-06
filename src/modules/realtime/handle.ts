import { Elysia } from "elysia";
import { AuthConstants } from "../auth/constants.ts";

export interface RealtimeActor {
  id: string;
  role: "admin" | "user";
}

export type RealtimeEvent =
  | {
      type: "reading";
      data: {
        node_id: string;
        temperature: number;
        humidity: number;
        gas: number;
        created_at: string;
      };
    }
  | {
      type: "alert";
      data: {
        id: string;
        node_id: string;
        type: string;
        status: "open" | "ack" | "resolved";
        created_at: string;
      };
    };

export interface RealtimeSocket {
  readonly readyState: number;
  send: (message: string) => number;
  close: (code?: number, reason?: string) => void;
}

export interface RealtimeLogger {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
  error: (fields: Record<string, unknown>, message: string) => void;
}

export interface RealtimeDependencies {
  origin: string;
  secure: boolean;
  currentSession: (token: string) => Promise<RealtimeActor | null>;
  canReadNode: (actor: RealtimeActor, nodeId: string) => Promise<boolean>;
  logger?: RealtimeLogger;
  maxClients?: number;
  backpressureLimit?: number;
}

export interface RealtimeHub {
  readonly size: number;
  publish: (event: RealtimeEvent) => Promise<void>;
  attach: (socket: RealtimeSocket, token: string) => boolean;
  detach: (socket: RealtimeSocket) => void;
}

const RealtimeLimits = {
    maxClients: 500,
    backpressureBytes: 64 * 1024,
  },
  sessionPattern = /^[A-Za-z0-9_-]{43}$/,
  consoleLogger: RealtimeLogger = {
    info: (fields, message) =>
      process.stdout.write(`${JSON.stringify({ ...fields, msg: message })}\n`),
    warn: (fields, message) =>
      process.stderr.write(`${JSON.stringify({ ...fields, msg: message })}\n`),
    error: (fields, message) =>
      process.stderr.write(`${JSON.stringify({ ...fields, msg: message })}\n`),
  };

// oxlint-disable-next-line one-var -- Keep cookie parsing in its own boundary helper.
const sessionCookie = (request: Request, secure: boolean) => {
  const name = secure ? AuthConstants.cookieName.production : AuthConstants.cookieName.development,
    value = request.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  return value && sessionPattern.test(value) ? value : undefined;
};

// oxlint-disable-next-line one-var -- Export handshake authentication as a focused testable boundary.
export const authenticateNativeRealtimeRequest = async (
  request: Request,
  dependencies: Pick<RealtimeDependencies, "currentSession" | "logger">,
) => {
  const logger = dependencies.logger ?? consoleLogger,
    authorization = request.headers.get("authorization"),
    token = authorization?.match(/^Bearer (?<token>[A-Za-z0-9_-]{43})$/)?.groups?.token;
  if (request.headers.has("origin") || request.headers.has("cookie")) {
    logger.warn(
      {
        event: "realtime.native.handshake.rejected",
        reason: request.headers.has("origin") ? "origin_not_allowed" : "cookie_not_allowed",
      },
      "Native WebSocket handshake rejected",
    );
    return { kind: "rejected" as const, status: 403 as const };
  }
  if (!token) {
    logger.warn(
      { event: "realtime.native.handshake.rejected", reason: "session_missing_or_malformed" },
      "Native WebSocket handshake rejected",
    );
    return { kind: "rejected" as const, status: 401 as const };
  }
  try {
    if (await dependencies.currentSession(token)) {
      return { kind: "authenticated" as const, token };
    }
    logger.warn(
      { event: "realtime.native.handshake.rejected", reason: "session_invalid" },
      "Native WebSocket handshake rejected",
    );
    return { kind: "rejected" as const, status: 401 as const };
  } catch {
    logger.error(
      { event: "realtime.native.handshake.session_check_failed" },
      "Native WebSocket session check failed",
    );
    return { kind: "rejected" as const, status: 503 as const };
  }
};

// oxlint-disable-next-line one-var -- Browser and native handshake boundaries remain separate exported operations.
export const authenticateRealtimeRequest = async (
  request: Request,
  dependencies: Pick<RealtimeDependencies, "origin" | "secure" | "currentSession" | "logger">,
) => {
  const logger = dependencies.logger ?? consoleLogger,
    token = sessionCookie(request, dependencies.secure);
  if (request.headers.get("origin") !== dependencies.origin) {
    logger.warn(
      { event: "realtime.handshake.rejected", reason: "origin_mismatch" },
      "WebSocket handshake rejected",
    );
    return { kind: "rejected" as const, status: 403 as const };
  }
  if (!token) {
    logger.warn(
      { event: "realtime.handshake.rejected", reason: "session_missing_or_malformed" },
      "WebSocket handshake rejected",
    );
    return { kind: "rejected" as const, status: 401 as const };
  }
  try {
    if (await dependencies.currentSession(token)) {
      return { kind: "authenticated" as const, token };
    }
    logger.warn(
      { event: "realtime.handshake.rejected", reason: "session_invalid" },
      "WebSocket handshake rejected",
    );
    return { kind: "rejected" as const, status: 401 as const };
  } catch {
    logger.error(
      { event: "realtime.handshake.session_check_failed" },
      "WebSocket session check failed",
    );
    return { kind: "rejected" as const, status: 503 as const };
  }
};

// oxlint-disable-next-line one-var -- Export socket admission as a focused testable boundary.
export const attachRealtimeSocket = (
  socket: RealtimeSocket,
  token: string | undefined,
  hub: RealtimeHub,
) => {
  if (!token) {
    socket.close(1008, "unauthorized");
    return false;
  }
  return hub.attach(socket, token);
};

// oxlint-disable-next-line one-var -- Export the hub factory as an independent API.
export const createRealtimeHub = (
  dependencies: Pick<
    RealtimeDependencies,
    "currentSession" | "canReadNode" | "logger" | "maxClients"
  >,
): RealtimeHub => {
  const clients = new Map<RealtimeSocket, string>(),
    logger = dependencies.logger ?? consoleLogger,
    maxClients = dependencies.maxClients ?? RealtimeLimits.maxClients;

  return {
    get size() {
      return clients.size;
    },
    attach(socket, token) {
      if (clients.size >= maxClients || !sessionPattern.test(token)) {
        logger.warn(
          { event: "realtime.client.rejected", reason: "capacity_or_invalid_session" },
          "WebSocket client rejected",
        );
        socket.close(1013, "server busy");
        return false;
      }
      clients.set(socket, token);
      logger.info(
        { event: "realtime.client.opened", clientCount: clients.size },
        "WebSocket client opened",
      );
      return true;
    },
    detach(socket) {
      if (clients.delete(socket)) {
        logger.info(
          { event: "realtime.client.closed", clientCount: clients.size },
          "WebSocket client closed",
        );
      }
    },
    async publish(event) {
      const nodeId = event.data.node_id;
      await Promise.all(
        [...clients].map(async ([socket, token]) => {
          if (socket.readyState !== 1) {
            clients.delete(socket);
            return;
          }
          let actor: RealtimeActor | null, permitted: boolean;
          try {
            actor = await dependencies.currentSession(token);
          } catch {
            clients.delete(socket);
            logger.error(
              { event: "realtime.publish.session_check_failed", type: event.type },
              "WebSocket session check failed",
            );
            socket.close(1011, "realtime authorization unavailable");
            return;
          }
          if (!actor) {
            clients.delete(socket);
            logger.warn(
              { event: "realtime.publish.session_invalid", type: event.type },
              "WebSocket session is no longer active",
            );
            socket.close(1008, "session expired");
            return;
          }
          try {
            permitted = await dependencies.canReadNode(actor, nodeId);
          } catch {
            clients.delete(socket);
            logger.error(
              { event: "realtime.publish.acl_check_failed", type: event.type },
              "WebSocket node authorization failed",
            );
            socket.close(1011, "realtime authorization unavailable");
            return;
          }
          if (!permitted) {
            return;
          }
          try {
            const currentActor = await dependencies.currentSession(token);
            if (!currentActor || currentActor.id !== actor.id || currentActor.role !== actor.role) {
              clients.delete(socket);
              logger.warn(
                { event: "realtime.publish.session_changed", type: event.type },
                "WebSocket session changed during publish",
              );
              socket.close(1008, "session expired");
              return;
            }
          } catch {
            clients.delete(socket);
            logger.error(
              { event: "realtime.publish.session_recheck_failed", type: event.type },
              "WebSocket session recheck failed",
            );
            socket.close(1011, "realtime authorization unavailable");
            return;
          }
          if (clients.get(socket) !== token || socket.readyState !== 1) {
            clients.delete(socket);
            return;
          }
          try {
            if (socket.send(JSON.stringify(event)) <= 0) {
              clients.delete(socket);
              logger.warn(
                { event: "realtime.publish.dropped", reason: "backpressure", type: event.type },
                "WebSocket event dropped",
              );
              socket.close(1013, "backpressure");
            }
          } catch {
            clients.delete(socket);
            logger.error(
              { event: "realtime.publish.send_failed", type: event.type },
              "WebSocket send failed",
            );
            socket.close(1011, "realtime send failed");
          }
        }),
      );
    },
  };
};

// oxlint-disable-next-line one-var, max-params -- Route wiring takes the explicit config and hub contract.
export const createRealtimeRoutes = (dependencies: RealtimeDependencies, hub: RealtimeHub) => {
  const handshakes = new WeakMap<Request, string>(),
    nativeHandshakes = new WeakMap<Request, string>();
  return new Elysia({ name: "realtime-routes" })
    .ws("/ws", {
      beforeHandle: async ({ request, set, status }) => {
        const result = await authenticateRealtimeRequest(request, dependencies);
        if (result.kind === "rejected") {
          set.status = result.status;
          let error = "unavailable";
          if (result.status === 401) {
            error = "unauthorized";
          } else if (result.status === 403) {
            error = "forbidden";
          }
          return status(result.status, { error });
        }
        handshakes.set(request, result.token);
      },
      open: (socket) => {
        const { request } = socket.data,
          token = handshakes.get(request);
        handshakes.delete(request);
        if (!token) {
          (dependencies.logger ?? consoleLogger).warn(
            { event: "realtime.client.rejected", reason: "missing_handshake" },
            "WebSocket client rejected",
          );
        }
        attachRealtimeSocket(socket, token, hub);
      },
      message: (socket) => {
        (dependencies.logger ?? consoleLogger).warn(
          { event: "realtime.client.message_rejected" },
          "WebSocket client messages are unsupported",
        );
        socket.close(1008, "client messages are not supported");
      },
      close: (socket) => hub.detach(socket),
      maxPayloadLength: 1024,
      backpressureLimit: dependencies.backpressureLimit ?? RealtimeLimits.backpressureBytes,
      closeOnBackpressureLimit: true,
    })
    .ws("/ws/native", {
      beforeHandle: async ({ request, set, status }) => {
        const result = await authenticateNativeRealtimeRequest(request, dependencies);
        if (result.kind === "rejected") {
          set.status = result.status;
          let error = "unavailable";
          if (result.status === 401) {
            error = "unauthorized";
          } else if (result.status === 403) {
            error = "forbidden";
          }
          return status(result.status, { error });
        }
        nativeHandshakes.set(request, result.token);
      },
      open: (socket) => {
        const { request } = socket.data,
          token = nativeHandshakes.get(request);
        nativeHandshakes.delete(request);
        if (!token) {
          (dependencies.logger ?? consoleLogger).warn(
            { event: "realtime.native.client.rejected", reason: "missing_handshake" },
            "Native WebSocket client rejected",
          );
        }
        attachRealtimeSocket(socket, token, hub);
      },
      message: (socket) => {
        (dependencies.logger ?? consoleLogger).warn(
          { event: "realtime.client.message_rejected" },
          "WebSocket client messages are unsupported",
        );
        socket.close(1008, "client messages are not supported");
      },
      close: (socket) => hub.detach(socket),
      maxPayloadLength: 1024,
      backpressureLimit: dependencies.backpressureLimit ?? RealtimeLimits.backpressureBytes,
      closeOnBackpressureLimit: true,
    });
};

// oxlint-disable-next-line one-var -- Export the adapter factory as an independent API.
export const createRealtimeAdapter = (dependencies: RealtimeDependencies) => {
  const hub = createRealtimeHub(dependencies);
  return { routes: createRealtimeRoutes(dependencies, hub), hub };
};
