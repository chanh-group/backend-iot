import { t } from "elysia";

export namespace AuthRequestDto {
  export const Login = t.Object({
    username: t.String({ minLength: 1, maxLength: 128 }),
    password: t.String({ minLength: 1, maxLength: 256 }),
  });

  // oxlint-disable-next-line one-var -- Login and logout accept distinct request schemas.
  export const Logout = t.Object({});

  export type Login = typeof Login.static;
  export type Logout = typeof Logout.static;
}
