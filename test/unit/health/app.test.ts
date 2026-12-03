import { describe, expect, test } from "bun:test";
import { app } from "../../../src/app.ts";

describe("GET /api/health", () => {
  test("returns an OK liveness response", async () => {
    const response = await app.handle(
      new Request("http://localhost/api/health"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("returns not found for an unknown route", async () => {
    const response = await app.handle(
      new Request("http://localhost/not-found"),
    );

    expect(response.status).toBe(404);
  });
});
