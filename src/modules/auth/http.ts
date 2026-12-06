export type HttpAuthMode = "bearer" | "cookie";

export type HttpAuthResult<Actor> =
  | { kind: "authenticated"; actor: Actor; mode: HttpAuthMode }
  | { kind: "unauthorized" }
  | { kind: "rejected" };

const bearerPattern = /^Bearer (?<token>[A-Za-z0-9_-]{43})$/;

// oxlint-disable-next-line one-var -- Keep the reusable request authenticator separate from its bearer pattern.
export const authenticateHttpRequest = async <Actor>(
  request: Request,
  cookieToken: string | undefined,
  currentSession: (token: string | undefined) => Promise<Actor | null>,
): Promise<HttpAuthResult<Actor>> => {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    if (request.headers.has("origin") || request.headers.has("cookie")) {
      return { kind: "rejected" };
    }
    const token = bearerPattern.exec(authorization)?.groups?.token;
    if (!token) {
      return { kind: "rejected" };
    }
    // oxlint-disable-next-line one-var -- Resolve the validated Bearer token in its own branch.
    const actor = await currentSession(token);
    return actor ? { kind: "authenticated", actor, mode: "bearer" } : { kind: "unauthorized" };
  }
  // oxlint-disable-next-line one-var -- Resolve the selected cookie channel, including a missing session token.
  const actor = await currentSession(cookieToken);
  return actor ? { kind: "authenticated", actor, mode: "cookie" } : { kind: "unauthorized" };
};

// oxlint-disable-next-line one-var -- Keep the mutation policy exported independently from authentication.
export const allowsHttpMutation = (request: Request, mode: HttpAuthMode, origin: string) =>
  request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json" &&
  (mode === "bearer"
    ? !request.headers.has("origin") && !request.headers.has("cookie")
    : request.headers.get("origin") === origin);
