import { describe, expect, it } from "bun:test";
import {
  closeMqttBounded,
  drainPendingAcks,
} from "../../../src/infrastructure/mqtt/command-shutdown.ts";

describe("command MQTT shutdown", () => {
  it("drains in-flight ACK persistence", async () => {
    const pending = new Set<Promise<void>>([Promise.resolve()]);
    expect(await drainPendingAcks(pending, 50)).toBe(true);
  });

  it("bounds ACK draining", async () => {
    const pending = new Set<Promise<void>>([new Promise(() => {})]);
    expect(await drainPendingAcks(pending, 5)).toBe(false);
  });

  it("closes gracefully when MQTT invokes the close callback", async () => {
    const calls: boolean[] = [];
    // oxlint-disable-next-line one-var -- Close assertion follows captured callback setup.
    const closed = await closeMqttBounded((force, done) => {
      calls.push(force);
      done();
    }, 50);
    expect(closed).toBe(true);
    expect(calls).toEqual([false]);
  });

  it("returns after bounded graceful and forced close attempts", async () => {
    const calls: boolean[] = [];
    // oxlint-disable-next-line one-var -- Close assertion follows captured callback setup.
    const closed = await closeMqttBounded((force) => {
      calls.push(force);
    }, 5);
    expect(closed).toBe(false);
    expect(calls).toEqual([false, true]);
  });

  it("forces close after graceful close times out", async () => {
    const calls: boolean[] = [];
    // oxlint-disable-next-line one-var -- Close assertion follows captured callback setup.
    const closed = await closeMqttBounded((force, done) => {
      calls.push(force);
      if (force) {
        done();
      }
    }, 5);
    expect(closed).toBe(false);
    expect(calls).toEqual([false, true]);
  });
});
