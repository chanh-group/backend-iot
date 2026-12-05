export const nodesPolicy = {
  defaultLimit: 100,
  maxLimit: 500,
} as const;

export const nodesCookie = {
  production: "__Host-session",
  development: "session",
} as const;

export const nodesCursorVersion = 1;
