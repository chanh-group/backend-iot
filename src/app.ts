import { Elysia } from "elysia";
import { authRoutes } from "./modules/auth/handle.ts";
import type { AuthService } from "./modules/auth/service.ts";

export function createApp(auth: AuthService, origin: string, secure: boolean) {
  return new Elysia()
    .get("/api/health", () => ({ status: "ok" }))
    .use(authRoutes(auth, origin, secure));
}

export const app = new Elysia().get("/api/health", () => ({ status: "ok" }));
