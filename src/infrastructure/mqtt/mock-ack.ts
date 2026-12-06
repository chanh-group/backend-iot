import { isValidNodeId } from "../../modules/nodes/node-id.ts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// oxlint-disable-next-line one-var -- Exported protocol parser is independent from its validator pattern.
export const parseMockAck = (topic: string, payload: Uint8Array) => {
  const match = /^granary\/(?<nodeId>[^/]+)\/mock\/ack$/.exec(topic),
    nodeId = match?.groups?.nodeId;
  if (!nodeId || !isValidNodeId(nodeId) || payload.byteLength > 1024) {
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Object.keys(decoded).length !== 2 ||
    !("command_id" in decoded) ||
    typeof decoded.command_id !== "string" ||
    !uuidPattern.test(decoded.command_id) ||
    !("status" in decoded) ||
    decoded.status !== "pong"
  ) {
    return null;
  }
  return { nodeId, commandId: decoded.command_id };
};
