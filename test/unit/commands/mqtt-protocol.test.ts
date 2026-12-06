import { expect, it } from "bun:test";
import { parseMockAck } from "../../../src/infrastructure/mqtt/mock-ack.ts";

const commandId = "086694e1-4216-4aef-9ed7-4548e0ec1a58",
  payload = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

it("accepts only the exact mock pong topic and payload contract", () => {
  expect(
    parseMockAck("granary/node-1/mock/ack", payload({ command_id: commandId, status: "pong" })),
  ).toEqual({
    nodeId: "node-1",
    commandId,
  });
  expect(
    parseMockAck("granary/other/ack", payload({ command_id: commandId, status: "pong" })),
  ).toBeNull();
  expect(
    parseMockAck("granary/bad+node/mock/ack", payload({ command_id: commandId, status: "pong" })),
  ).toBeNull();
  expect(
    parseMockAck("granary/node-1/mock/ack", payload({ command_id: "not-a-uuid", status: "pong" })),
  ).toBeNull();
  expect(
    parseMockAck("granary/node-1/mock/ack", payload({ command_id: commandId, status: "failed" })),
  ).toBeNull();
  expect(
    parseMockAck(
      "granary/node-1/mock/ack",
      payload({ command_id: commandId, status: "pong", extra: true }),
    ),
  ).toBeNull();
  expect(parseMockAck("granary/node-1/mock/ack", new TextEncoder().encode("{"))).toBeNull();
  expect(parseMockAck("granary/node-1/mock/ack", new Uint8Array(1025))).toBeNull();
});
