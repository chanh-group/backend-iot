import { describe, expect, it } from "bun:test";
import { emitPostCommit } from "../../src/modules/post-commit.ts";

describe("post-commit emitter", () => {
  it("swallows rejected error-reporting callbacks", async () => {
    let reported = false;
    const event = {
      type: "telemetry.received" as const,
      telemetry: {
        node_id: "post-commit-test",
        temperature: 24,
        humidity: 40,
        gas: 500,
        fan: 0 as const,
        buzzer: 0 as const,
        mode: "auto",
        state: "normal",
        sensor_ok: true,
        rssi: -40,
        uptime: 1,
      },
      receivedAt: new Date("2026-12-06T12:00:00.000Z"),
    };

    expect(() =>
      emitPostCommit(
        {
          emit: async () => {
            throw new Error("emitter failed");
          },
          onError: async () => {
            reported = true;
            throw new Error("reporting failed");
          },
        },
        event,
      ),
    ).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported).toBe(true);
  });
});
