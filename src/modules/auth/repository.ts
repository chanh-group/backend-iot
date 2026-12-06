export interface AuthUser {
  id: string;
  username: string;
  passwordHash: string;
  active: boolean;
  role: "admin" | "user";
}

export interface AuthRepository {
  findUser: (username: string) => Promise<AuthUser | undefined>;
  removeExpiredSessions: (now: Date) => Promise<void>;
  createSession: (user: AuthUser, tokenHash: string, expiresAt: Date) => Promise<boolean>;
  findActiveSessionUser: (
    tokenHash: string,
    now: Date,
  ) => Promise<Omit<AuthUser, "passwordHash"> | null>;
  deleteSession: (tokenHash: string) => Promise<void>;
}
