import { describe, expect, test } from "bun:test";
import {
  decodeAlertCursor,
  encodeAlertCursor,
  AlertsService,
} from "../../../src/modules/alerts/service.ts";
import type { Alert, AlertsRepository } from "../../../src/modules/alerts/repository.ts";

const alert = (id: string, status = "open") =>
  ({
    id,
    nodeId: "n1",
    type: "humidity_high",
    value: 90,
    status,
    createdAt: new Date("2026-01-01T12:00:00.000Z"),
    cursorCreatedAt: "2026-01-01T12:00:00.000500Z",
    acknowledgedAt: status === "ack" ? new Date("2026-01-01T12:01:00.000Z") : null,
    acknowledgedBy: null,
    acknowledgedByUserId: null,
    resolvedAt: null,
  }) as Alert;

describe("AlertsService", () => {
  test("fetches one extra row and binds the next cursor to filters", async () => {
    let requested = 0;
    const filters = { nodeId: "n1", status: "open" as const },
      service = new AlertsService({
        list: async (input: Parameters<AlertsRepository["list"]>[0]) => {
          requested = input.limit;
          return [
            alert("00000000-0000-4000-8000-000000000002"),
            alert("00000000-0000-4000-8000-000000000001"),
          ];
        },
      } as never),
      page = await service.list(filters, 1);
    expect(requested).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.next_cursor).toBeString();
    expect(decodeAlertCursor(page.next_cursor ?? undefined, filters)).toEqual({
      createdAt: "2026-01-01T12:00:00.000500Z",
      id: "00000000-0000-4000-8000-000000000002",
    });
    expect(decodeAlertCursor(page.next_cursor ?? undefined, { status: "ack" })).toBeNull();
  });

  test("passes a decoded microsecond cursor through to the repository without rounding", async () => {
    const filters = { from: new Date("2026-01-01T12:00:00.000Z") },
      exactCursor = {
        createdAt: "2026-01-01T12:00:00.000500Z",
        id: "00000000-0000-4000-8000-000000000002",
      },
      encoded = encodeAlertCursor(filters, exactCursor),
      decoded = decodeAlertCursor(encoded, filters);
    let passedCursor: unknown;
    // oxlint-disable-next-line one-var -- The repository spy is specific to this cursor pass-through test.
    const service = new AlertsService({
      list: async (input: Parameters<AlertsRepository["list"]>[0]) => {
        passedCursor = input.cursor;
        return [];
      },
    } as never);
    if (!decoded) {
      throw new Error("Expected a valid microsecond cursor");
    }
    await service.list(filters, 10, { cursor: decoded });
    expect(decoded).toEqual(exactCursor);
    expect(passedCursor).toEqual(exactCursor);
  });

  test("rejects noncanonical, invalid-calendar, and out-of-filter cursor timestamps", () => {
    const filters = { from: new Date("2026-01-01T12:00:00.000Z") },
      cursorPayload = (createdAt: string) =>
        Buffer.from(
          JSON.stringify({
            v: 1,
            nodeId: null,
            status: null,
            from: filters.from?.toISOString(),
            to: null,
            createdAt,
            id: "00000000-0000-4000-8000-000000000002",
          }),
        ).toString("base64url");
    expect(decodeAlertCursor(cursorPayload("2026-01-01T12:00:00.000500Z"), filters)).toEqual({
      createdAt: "2026-01-01T12:00:00.000500Z",
      id: "00000000-0000-4000-8000-000000000002",
    });
    expect(decodeAlertCursor(cursorPayload("2026-01-01T12:00:00.000Z"), filters)).toBeNull();
    expect(decodeAlertCursor(cursorPayload("2026-02-30T12:00:00.000500Z"), filters)).toBeNull();
    expect(decodeAlertCursor(cursorPayload("2026-01-01T11:59:59.999999Z"), filters)).toBeNull();
    expect(decodeAlertCursor("not-a-cursor", filters)).toBeNull();
  });

  test("returns all rows without a cursor when the page is complete", async () => {
    const service = new AlertsService({
        list: async () => [alert("00000000-0000-4000-8000-000000000001")],
      } as never),
      page = await service.list({}, 1);
    expect(page.items).toHaveLength(1);
    expect(page.next_cursor).toBeNull();
  });

  test("distinguishes missing and resolved alerts while allowing idempotent acknowledgements", async () => {
    const repository = {
        acknowledge: async (id: string) =>
          id === "missing"
            ? null
            : {
                alert: alert(id, id === "resolved" ? "resolved" : "ack"),
                changed: id !== "resolved" && id !== "acked",
              },
      },
      service = new AlertsService(repository as never);
    expect(await service.acknowledge("missing", { id: "admin", role: "admin" })).toEqual({
      kind: "missing",
    });
    expect(await service.acknowledge("resolved", { id: "admin", role: "admin" })).toEqual({
      kind: "resolved",
    });
    expect(await service.acknowledge("acked", { id: "admin", role: "admin" })).toMatchObject({
      kind: "ok",
      alert: { status: "ack" },
    });
  });

  test("emits only newly committed ACK transitions and ignores emitter failures", async () => {
    const events: unknown[] = [],
      service = new AlertsService(
        {
          acknowledge: async (id: string) => ({ alert: alert(id, "ack"), changed: id === "new" }),
        } as never,
        {
          emit: async (event) => {
            events.push(event);
            throw new Error("offline");
          },
        },
      );
    await service.acknowledge("new", { id: "admin", role: "admin" });
    await service.acknowledge("old", { id: "admin", role: "admin" });
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "alert.acknowledged", alert: { id: "new" } });
  });
});
