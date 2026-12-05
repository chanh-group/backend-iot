import { t } from "elysia";

export namespace AuthResponseDto {
  export const Error = t.Object({ error: t.String() });
  // oxlint-disable-next-line one-var -- Named DTO schemas remain independently addressable public contracts.
  export const User = t.Object({
    id: t.String(),
    username: t.String(),
    role: t.Literal("admin"),
  });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const Login = t.Object({ user: User });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const Me = t.Object({ user: User });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const Logout = t.Object({ status: t.Literal("ok") });

  export type Error = typeof Error.static;
  export type User = typeof User.static;
  export type Login = typeof Login.static;
  export type Me = typeof Me.static;
  export type Logout = typeof Logout.static;
}
