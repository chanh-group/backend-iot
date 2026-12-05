import { describe, expect, test } from "bun:test";
import { Writable } from "node:stream";
import { createLogger } from "../../../src/infrastructure/logging/logger.ts";

describe("createLogger", () => {
  test("adds service context and redacts common secret fields", async () => {
    let output = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
    const logger = createLogger({ environment: "test", logLevel: "info" }, destination);
    logger.info({ password: "secret", nested: { token: "also-secret" } }, "event");
    await new Promise<void>((resolve) => logger.flush(() => resolve()));
    logger.info("after flush");

    expect(output).toContain('"service":"backend-iot"');
    expect(output).toContain('"environment":"test"');
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain("secret");
    destination.end();
  });
});
