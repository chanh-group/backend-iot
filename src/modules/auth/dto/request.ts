import { t } from "elysia";

export namespace AuthRequestDto {
  export const Login = t.Object({
    username: t.String({ minLength: 1, maxLength: 128 }),
    password: t.String({ minLength: 1, maxLength: 256 }),
  });

  export const Logout = t.Object({});

  export type Login = typeof Login.static;
  export type Logout = typeof Logout.static;
}
