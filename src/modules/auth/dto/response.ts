import { t } from "elysia";

export namespace AuthResponseDto {
  export const Error = t.Object({ error: t.String() });
  // oxlint-disable-next-line one-var -- Named DTO schemas remain independently addressable public contracts.
  export const User = t.Object({
    id: t.String(),
    username: t.String(),
    role: t.Union([t.Literal("admin"), t.Literal("user")]),
  });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const Login = t.Object({ user: User }),
    NativeLogin = t.Object({ user: User, token: t.String() });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const Me = t.Object({ user: User });
  // oxlint-disable-next-line one-var -- Keep the create-user response separately named for route declarations.
  export const CreateUser = t.Object({
    user: t.Object({ id: t.String(), username: t.String(), role: t.Literal("user") }),
  });
  // oxlint-disable-next-line one-var -- Keep list-users response separate from create-user DTO.
  export const ListUsers = t.Object({
    items: t.Array(
      t.Object({
        id: t.String(),
        username: t.String(),
        isActive: t.Boolean(),
        createdAt: t.String(),
        permissions: t.Array(
          t.Object({
            nodeId: t.String(),
            permission: t.Union([t.Literal("read"), t.Literal("write")]),
          }),
        ),
      }),
    ),
  });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const GrantNodePermission = t.Object({ status: t.Literal("ok") });
  // oxlint-disable-next-line one-var -- Mutating admin routes return an explicit generic success DTO.
  export const MutationOk = t.Object({ status: t.Literal("ok") });
  // oxlint-disable-next-line one-var -- Keep response schemas separately named for route declarations.
  export const Logout = t.Object({ status: t.Literal("ok") });

  export type Error = typeof Error.static;
  export type User = typeof User.static;
  export type Login = typeof Login.static;
  export type Me = typeof Me.static;
  export type MutationOk = typeof MutationOk.static;
  export type Logout = typeof Logout.static;
}
