import { describe, expect, test } from "bun:test";
import {
  decodeReadingCursor,
  NodesService,
} from "../../../src/modules/nodes/service.ts";

const reading = (id: bigint, receivedAt: string) =>
  ({
    id,
    receivedAt,
    nodeId: "n1",
    temperature: 21,
    humidity: 50,
    gas: 10,
    fan: 0,
    buzzer: 0,
    mode: "auto",
    state: "NORMAL",
    sensorOk: true,
    rssi: -50,
    uptime: 1,
  }) as never;

describe("NodesService history pagination", () => {
  test("fetches one extra row and returns string ids and a bound next cursor", async () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2026-01-02T00:00:00.000Z");
    let requested = 0;
    const service = new NodesService({
      history: async (_node: string, _from: Date, _to: Date, limit: number) => {
        requested = limit;
        return [
          reading(3n, "2026-01-01T12:00:00.000500Z"),
          reading(2n, "2026-01-01T12:00:00.000400Z"),
        ];
      },
    } as never);
    const page = await service.history("n1", from, to, 1);
    expect(requested).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe("3");
    expect(page.items[0]?.receivedAt).toBe("2026-01-01T12:00:00.000500Z");
    expect(page.items[0]).not.toHaveProperty("cursorReceivedAt");
    expect(page.next_cursor).toBeString();
    const decoded = decodeReadingCursor(page.next_cursor!, "n1", from, to);
    expect(decoded).toEqual({
      id: 3n,
      receivedAt: "2026-01-01T12:00:00.000500Z",
    });

    let secondPageCursor: unknown;
    const secondPage = new NodesService({
      history: async (
        _node: string,
        receivedFrom: Date,
        receivedTo: Date,
        _limit: number,
        cursor?: { receivedAt: string; id: bigint },
      ) => {
        expect(receivedFrom).toBe(from);
        expect(receivedTo).toBe(to);
        secondPageCursor = cursor;
        return [reading(2n, "2026-01-01T12:00:00.000400Z")];
      },
    } as never);
    const next = await secondPage.history("n1", from, to, 1, decoded!);
    expect(secondPageCursor).toEqual({
      receivedAt: "2026-01-01T12:00:00.000500Z",
      id: 3n,
    });
    expect(next.items[0]?.receivedAt).toBe("2026-01-01T12:00:00.000400Z");
    expect(next.items[0]).not.toHaveProperty("cursorReceivedAt");
    expect(
      decodeReadingCursor(page.next_cursor!, "other", from, to),
    ).toBeNull();
    expect(
      decodeReadingCursor(
        page.next_cursor!,
        "n1",
        from,
        new Date("2026-01-03T00:00:00.000Z"),
      ),
    ).toBeNull();
  });

  test("checks active-node existence before reading latest data", async () => {
    let latestCalls = 0;
    const inactive = new NodesService({
      exists: async () => false,
      latest: async () => {
        latestCalls += 1;
        return reading(1n, "2026-01-01T00:00:00.000000Z");
      },
    } as never);
    expect(await inactive.latest("inactive-node")).toBeNull();
    expect(latestCalls).toBe(0);

    const active = new NodesService({
      exists: async () => true,
      latest: async () => {
        latestCalls += 1;
        return reading(1n, "2026-01-01T00:00:00.000000Z");
      },
    } as never);
    expect(await active.latest("active-node")).not.toBeNull();
    expect(latestCalls).toBe(1);
  });

  test("rejects malformed, out-of-range, and invalid-bound cursors", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2026-01-02T00:00:00.000Z");
    expect(decodeReadingCursor("not-a-cursor", "n1", from, to)).toBeNull();
    const invalid = Buffer.from(
      JSON.stringify({
        v: 1,
        n: "n1",
        f: from.toISOString(),
        t: to.toISOString(),
        r: "2026-01-02T00:00:00.000000Z",
        i: "1",
      }),
    ).toString("base64url");
    expect(decodeReadingCursor(invalid, "n1", from, to)).toBeNull();
    const numericId = Buffer.from(
      JSON.stringify({
        v: 1,
        n: "n1",
        f: from.toISOString(),
        t: to.toISOString(),
        r: "2026-01-01T00:00:00.000000Z",
        i: 1,
      }),
    ).toString("base64url");
    expect(decodeReadingCursor(numericId, "n1", from, to)).toBeNull();
    const leadingZeroId = Buffer.from(
      JSON.stringify({
        v: 1,
        n: "n1",
        f: from.toISOString(),
        t: to.toISOString(),
        r: "2026-01-01T00:00:00.000000Z",
        i: "01",
      }),
    ).toString("base64url");
    expect(decodeReadingCursor(leadingZeroId, "n1", from, to)).toBeNull();
    const invalidTimestamp = Buffer.from(
      JSON.stringify({
        v: 1,
        n: "n1",
        f: from.toISOString(),
        t: to.toISOString(),
        r: "2026-02-30T00:00:00.000000Z",
        i: "1",
      }),
    ).toString("base64url");
    expect(decodeReadingCursor(invalidTimestamp, "n1", from, to)).toBeNull();
    const noMicroseconds = Buffer.from(
      JSON.stringify({
        v: 1,
        n: "n1",
        f: from.toISOString(),
        t: to.toISOString(),
        r: "2026-01-01T00:00:00.000Z",
        i: "1",
      }),
    ).toString("base64url");
    expect(decodeReadingCursor(noMicroseconds, "n1", from, to)).toBeNull();
    const cursorForId = (id: string) =>
      Buffer.from(
        JSON.stringify({
          v: 1,
          n: "n1",
          f: from.toISOString(),
          t: to.toISOString(),
          r: "2026-01-01T12:00:00.000500Z",
          i: id,
        }),
      ).toString("base64url");
    expect(
      decodeReadingCursor(cursorForId("9223372036854775807"), "n1", from, to),
    ).toEqual({
      receivedAt: "2026-01-01T12:00:00.000500Z",
      id: 9_223_372_036_854_775_807n,
    });
    expect(
      decodeReadingCursor(cursorForId("9223372036854775808"), "n1", from, to),
    ).toBeNull();
    const nonObject = Buffer.from("null").toString("base64url");
    expect(decodeReadingCursor(nonObject, "n1", from, to)).toBeNull();
  });
});
