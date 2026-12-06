import { Elysia, t } from "elysia";
import { AuthConstants } from "../auth/constants.ts";
import { allowsHttpMutation, authenticateHttpRequest } from "../auth/http.ts";
import type { AuthService } from "../auth/service.ts";
import type { NodesService } from "../nodes/service.ts";
import { NodeIdPattern } from "../nodes/node-id.ts";
import type { CommandsService } from "./service.ts";

const CommandBody = t.Object({ type: t.Literal("ping") }),
  CommandParams = t.Object({
    id: t.String({ minLength: 1, maxLength: 128, pattern: NodeIdPattern.source }),
  }),
  CommandIdParams = t.Object({
    id: t.String({ minLength: 1, maxLength: 128, pattern: NodeIdPattern.source }),
    commandId: t.String({ format: "uuid" }),
  }),
  commandDto = (command: NonNullable<Awaited<ReturnType<CommandsService["get"]>>>) => ({
    command_id: command.id,
    node_id: command.nodeId,
    type: command.type,
    created_at: command.createdAt.toISOString(),
    publish_status: command.publishStatus,
    published_at: command.publishedAt?.toISOString() ?? null,
    result: command.result,
    responded_at: command.respondedAt?.toISOString() ?? null,
    ack_deadline_at: command.ackDeadlineAt.toISOString(),
    error: command.error,
  });

// oxlint-disable-next-line max-params, one-var -- Explicit boundary dependencies mirror other feature route factories.
export const commandsRoutes = (
  commands: CommandsService,
  auth: AuthService,
  nodes: NodesService,
  options: { origin: string; secure: boolean },
) => {
  const cookieName = options.secure
      ? AuthConstants.cookieName.production
      : AuthConstants.cookieName.development,
    cookie = t.Cookie({ [cookieName]: t.Optional(t.String()) });
  return new Elysia({ name: "commands-routes" })
    .derive(async ({ cookie: cookies, request }) => {
      const session = (cookies as Record<string, { value?: string } | undefined>)[cookieName];
      return {
        commandAuthentication: await authenticateHttpRequest(request, session?.value, (token) =>
          auth.current(token),
        ),
      };
    })
    .onError(({ code, status }) =>
      code === "VALIDATION"
        ? status(400, { error: "invalid_request" })
        : status(500, { error: "internal_error" }),
    )
    .post(
      "/api/nodes/:id/commands",
      async ({ commandAuthentication, params, request, status }) => {
        if (commandAuthentication.kind !== "authenticated") {
          return status(401, { error: "unauthorized" });
        }
        if (!allowsHttpMutation(request, commandAuthentication.mode, options.origin)) {
          return status(403, { error: "forbidden" });
        }
        const { actor } = commandAuthentication;
        if (!(await nodes.exists(params.id))) {
          return status(404, { error: "not_found" });
        }
        if (actor.role !== "admin" && !(await auth.hasNodePermission(actor, params.id, "write"))) {
          return status(404, { error: "not_found" });
        }
        // oxlint-disable-next-line one-var -- Result is produced after node-scoped authorization.
        const result = await commands.ping(params.id, actor.id);
        return status(202, { command: commandDto(result) });
      },
      { params: CommandParams, body: CommandBody, cookie },
    )
    .get(
      "/api/nodes/:id/commands/:commandId",
      async ({ commandAuthentication, params, status }) => {
        if (commandAuthentication.kind !== "authenticated") {
          return status(401, { error: "unauthorized" });
        }
        const { actor } = commandAuthentication;
        if (actor.role !== "admin" && !(await auth.hasNodePermission(actor, params.id, "read"))) {
          return status(404, { error: "not_found" });
        }
        // oxlint-disable-next-line one-var -- Command lookup follows fresh node authorization.
        const command = await commands.get(params.id, params.commandId);
        return command ? { command: commandDto(command) } : status(404, { error: "not_found" });
      },
      { params: CommandIdParams, cookie },
    );
};
