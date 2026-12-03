import { Elysia } from "elysia";

export const app = new Elysia().get("/api/health", () => ({ status: "ok" }));
