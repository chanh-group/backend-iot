export const AuthConstants = {
  policy: {
    windowMs: 15 * 60_000,
    maxFailures: 8,
    maxTrackedIps: 10_000,
    sessionMs: 8 * 60 * 60_000,
    sessionSeconds: 8 * 60 * 60,
  },
  cookieName: {
    production: "__Host-session",
    development: "session",
  },
  cookie: {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
  },
} as const;
