import { Elysia } from "elysia";
import { authRoutes } from "./modules/auth/handle.ts";
import type { AuthService } from "./modules/auth/service.ts";
import { nodesRoutes } from "./modules/nodes/handle.ts";
import type { NodesService } from "./modules/nodes/service.ts";

export function createApp(
  auth: AuthService,
  nodes: NodesService,
  origin: string,
  secure: boolean,
) {
  return new Elysia()
    .get("/api/health", () => ({ status: "ok" }))
    .use(authRoutes(auth, origin, secure))
    .use(nodesRoutes(nodes, auth, secure));
}

export const app = new Elysia().get("/api/health", () => ({ status: "ok" }));
