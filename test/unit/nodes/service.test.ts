import { describe, expect, test } from "bun:test";
import { decodeReadingCursor, NodesService } from "../../../src/modules/nodes/service.ts";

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
    const from = new Date("2026-01-01T00:00:00.000Z"),
      to = new Date("2026-01-02T00:00:00.000Z");
    let requested = 0;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const service = new NodesService({
        // oxlint-disable-next-line max-params -- The mock matches the production callback signature under test.
        history: async (_node: string, _from: Date, _to: Date, limit: number) => {
          requested = limit;
          return [
            reading(3n, "2026-01-01T12:00:00.000500Z"),
            reading(2n, "2026-01-01T12:00:00.000400Z"),
          ];
        },
      } as never),
      page = await service.history("n1", from, to, 1);
    expect(requested).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe("3");
    expect(page.items[0]?.receivedAt).toBe("2026-01-01T12:00:00.000500Z");
    expect(page.items[0]).not.toHaveProperty("cursorReceivedAt");
    expect(page.next_cursor).toBeString();
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const nextCursor = page.next_cursor;
    if (nextCursor == null) {
      throw new Error("Expected next page cursor");
    }
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const decoded = decodeReadingCursor(nextCursor, "n1", from, to);
    expect(decoded).toEqual({
      id: 3n,
      receivedAt: "2026-01-01T12:00:00.000500Z",
    });
    if (!decoded) {
      throw new Error("Expected decoded page cursor");
    }

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    let secondPageCursor: unknown;
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const secondPage = new NodesService({
        // oxlint-disable-next-line max-params -- The mock matches the production callback signature under test.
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
      } as never),
      next = await secondPage.history("n1", from, to, 1, decoded);
    expect(secondPageCursor).toEqual({
      receivedAt: "2026-01-01T12:00:00.000500Z",
      id: 3n,
    });
    expect(next.items[0]?.receivedAt).toBe("2026-01-01T12:00:00.000400Z");
    expect(next.items[0]).not.toHaveProperty("cursorReceivedAt");
    expect(decodeReadingCursor(nextCursor, "other", from, to)).toBeNull();
    expect(
      decodeReadingCursor(nextCursor, "n1", from, new Date("2026-01-03T00:00:00.000Z")),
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

    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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

  test("classifies telemetry freshness only while MQTT is observable", async () => {
    const now = new Date("2026-01-01T00:01:00.000Z"),
      node = {
        nodeId: "n1",
        name: null,
        location: null,
        isActive: true,
        lastSeenAt: new Date(now.getTime() - 30_000) as Date | null,
        latest: null,
      },
      repository = { list: async () => [node] },
      connected = new NodesService(repository as never, () => true),
      disconnected = new NodesService(repository as never, () => false);

    expect((await connected.list(now))[0]?.freshness).toBe("fresh");
    node.lastSeenAt = new Date(now.getTime() - 30_001);
    expect((await connected.list(now))[0]?.freshness).toBe("stale");
    expect((await disconnected.list(now))[0]?.freshness).toBe("unknown");
    node.lastSeenAt = null;
    expect((await connected.list(now))[0]?.freshness).toBe("no_telemetry");
    expect((await disconnected.list(now))[0]?.freshness).toBe("no_telemetry");

    node.lastSeenAt = now;
    let brokerObservable = true,
      finishList: ((rows: (typeof node)[]) => void) | undefined;
    // oxlint-disable-next-line one-var -- The delayed repository starts a separate async act phase.
    const delayedRepository = {
        list: () =>
          new Promise<(typeof node)[]>((resolve) => {
            finishList = resolve;
          }),
      },
      delayedService = new NodesService(delayedRepository as never, () => brokerObservable),
      delayedList = delayedService.list(now);
    brokerObservable = false;
    finishList?.([node]);
    expect((await delayedList)[0]?.freshness).toBe("unknown");
  });

  test("rejects malformed, out-of-range, and invalid-bound cursors", () => {
    const from = new Date("2026-01-01T00:00:00.000Z"),
      to = new Date("2026-01-02T00:00:00.000Z");
    expect(decodeReadingCursor("not-a-cursor", "n1", from, to)).toBeNull();
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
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
    expect(decodeReadingCursor(cursorForId("9223372036854775807"), "n1", from, to)).toEqual({
      receivedAt: "2026-01-01T12:00:00.000500Z",
      id: 9_223_372_036_854_775_807n,
    });
    expect(decodeReadingCursor(cursorForId("9223372036854775808"), "n1", from, to)).toBeNull();
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const nonObject = Buffer.from("null").toString("base64url");
    expect(decodeReadingCursor(nonObject, "n1", from, to)).toBeNull();
  });
});
