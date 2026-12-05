export const authPolicy = {
  windowMs: 15 * 60_000,
  maxFailures: 8,
  maxTrackedIps: 10_000,
  sessionMs: 8 * 60 * 60_000,
  sessionSeconds: 8 * 60 * 60,
} as const;

export const authCookie = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
} as const;
