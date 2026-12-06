import { t } from "elysia";

export namespace AuthRequestDto {
  export const Login = t.Object({
    username: t.String({ minLength: 1, maxLength: 128 }),
    password: t.String({ minLength: 1, maxLength: 256 }),
  });

  // oxlint-disable-next-line one-var -- Separate request DTOs are independent route contracts.
  export const CreateUser = t.Object({
    username: t.String({ minLength: 1, maxLength: 128, pattern: "\\S" }),
    password: t.String({ minLength: 12, maxLength: 256 }),
  });

  // oxlint-disable-next-line one-var -- Permission and logout accept distinct request schemas.
  export const GrantNodePermission = t.Object({
    permission: t.Optional(t.Union([t.Literal("read"), t.Literal("write")])),
  });
  // oxlint-disable-next-line one-var -- Logout has an intentionally empty body schema.
  export const Logout = t.Object({});

  export type Login = typeof Login.static;
  export type CreateUser = typeof CreateUser.static;
  export type GrantNodePermission = typeof GrantNodePermission.static;
  export type Logout = typeof Logout.static;
}
