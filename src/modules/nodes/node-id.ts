// oxlint-disable-next-line no-control-regex -- NUL is invalid in PostgreSQL text and MQTT topic strings.
export const NodeIdPattern = /^[^/+#\u0000]+$/,
  isValidNodeId = (nodeId: string) => NodeIdPattern.test(nodeId);
