export const NodesConstants = {
  policy: {
    defaultLimit: 100,
    maxLimit: 500,
  },

  cursorVersion: 1,
  telemetryIntervalMs: 10_000,
  telemetryStaleAfterMs: 30_000,
} as const;
