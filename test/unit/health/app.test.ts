import { describe, expect, test } from "bun:test";
import { Writable } from "node:stream";
import { app, createApp } from "../../../src/app.ts";
import { createLogger } from "../../../src/infrastructure/logging/logger.ts";

describe("GET /api/health", () => {
  test("returns an OK liveness response", async () => {
    const response = await app.handle(new Request("http://localhost/api/health"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("composes auth routes with the configured origin", async () => {
    const composed = createApp(
      {
        login: async () => ({ kind: "invalid" as const }),
        current: async (token?: string) =>
          token === "x".repeat(43) ? { id: "u1", username: "test", role: "admin" } : null,
        logout: async () => undefined,
      } as never,
      {
        list: async () => [],
        latest: async () => null,
        history: async () => [],
        exists: async () => false,
      } as never,
      "https://iot.example",
      true,
    );
    // oxlint-disable-next-line one-var -- Separate the unauthenticated response assertion from success cases.
    const unauthorizedMe = await composed.handle(new Request("https://iot.example/api/auth/me"));
    expect(unauthorizedMe.status).toBe(401);
    expect(unauthorizedMe.headers.get("Cache-Control")).toBe("no-store");
    // oxlint-disable-next-line one-var -- Group the native response requests for shared cache assertions.
    const nativeHeaders = { authorization: `Bearer ${"x".repeat(43)}` },
      nativeMe = await composed.handle(
        new Request("https://iot.example/api/auth/me", { headers: nativeHeaders }),
      ),
      nativeNodes = await composed.handle(
        new Request("https://iot.example/api/nodes", { headers: nativeHeaders }),
      );
    expect(nativeMe.status).toBe(200);
    expect(nativeMe.headers.get("Cache-Control")).toBe("no-store");
    expect(nativeNodes.status).toBe(200);
    expect(nativeNodes.headers.get("Cache-Control")).toBe("no-store");
    expect(
      await (await composed.handle(new Request("https://iot.example/api/health"))).json(),
    ).toEqual({ status: "ok" });
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const protectedNodes = await composed.handle(new Request("https://iot.example/api/nodes"));
    expect(protectedNodes.status).toBe(401);
    expect(await protectedNodes.json()).toEqual({ error: "unauthorized" });
  });

  test("returns not found for an unknown route", async () => {
    const response = await app.handle(new Request("http://localhost/not-found"));

    expect(response.status).toBe(404);
  });

  test("preserves validation and internal error statuses", async () => {
    const composed = createApp(
      {
        login: async () => ({ kind: "invalid" as const }),
        current: async () => {
          throw new Error("private error");
        },
        logout: async () => undefined,
      } as never,
      {
        list: async () => [],
        latest: async () => null,
        history: async () => [],
        exists: async () => false,
      } as never,
      "https://iot.example",
      true,
    );
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const invalid = await composed.handle(
      new Request("https://iot.example/api/auth/login", {
        method: "POST",
        headers: {
          origin: "https://iot.example",
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const internal = await composed.handle(new Request("https://iot.example/api/auth/me"));
    expect(invalid.status).toBe(400);
    expect(internal.status).toBe(500);
    expect(internal.headers.get("X-Request-Id")).toBeTruthy();
  });

  test("assigns internal request IDs and logs one allowlisted completion per concurrent request", async () => {
    let output = "";
    const logger = createLogger(
      { environment: "test", logLevel: "info" },
      new Writable({
        write(chunk, _encoding, callback) {
          output += chunk.toString();
          callback();
        },
      }),
    );
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const composed = createApp(
      {
        login: async () => ({ kind: "invalid" as const }),
        current: async () => null,
        logout: async () => undefined,
      } as never,
      {
        list: async () => [],
        latest: async () => null,
        history: async () => [],
        exists: async () => false,
      } as never,
      "https://iot.example",
      true,
      logger,
    );
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const [health, unauthorized] = await Promise.all([
      composed.handle(
        new Request("https://iot.example/api/health?token=query-secret", {
          headers: {
            "X-Request-Id": "caller-id",
            cookie: "session=cookie-secret",
          },
        }),
      ),
      composed.handle(
        new Request("https://iot.example/api/auth/me", {
          headers: { cookie: "session=other-secret" },
        }),
      ),
    ]);
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const ids = [health.headers.get("X-Request-Id"), unauthorized.headers.get("X-Request-Id")];
    expect(ids.every((id) => Boolean(id) && id !== "caller-id")).toBe(true);
    expect(new Set(ids).size).toBe(2);
    expect(unauthorized.status).toBe(401);
    await new Promise<void>((resolve) => logger.flush(() => setTimeout(resolve, 0)));
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const lines = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => line.statusCode).sort()).toEqual([200, 401]);
    expect(lines.map((line) => line.requestId).sort()).toEqual(ids.sort());
    expect(
      lines.every((line) => line.event === "http.request.completed" && line.durationMs >= 0),
    ).toBe(true);
    expect(output).not.toContain("query-secret");
    expect(output).not.toContain("cookie-secret");
    expect(output).not.toContain("token=");
  });
});
