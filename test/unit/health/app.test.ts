import { describe, expect, test } from "bun:test";
import { app, createApp } from "../../../src/app.ts";

describe("GET /api/health", () => {
  test("returns an OK liveness response", async () => {
    const response = await app.handle(
      new Request("http://localhost/api/health"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("composes auth routes with the configured origin", async () => {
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
    );
    expect(
      (await composed.handle(new Request("https://iot.example/api/auth/me")))
        .status,
    ).toBe(401);
    expect(
      await (
        await composed.handle(new Request("https://iot.example/api/health"))
      ).json(),
    ).toEqual({ status: "ok" });
    const protectedNodes = await composed.handle(
      new Request("https://iot.example/api/nodes"),
    );
    expect(protectedNodes.status).toBe(401);
    expect(await protectedNodes.json()).toEqual({ error: "unauthorized" });
  });

  test("returns not found for an unknown route", async () => {
    const response = await app.handle(
      new Request("http://localhost/not-found"),
    );

    expect(response.status).toBe(404);
  });
});
