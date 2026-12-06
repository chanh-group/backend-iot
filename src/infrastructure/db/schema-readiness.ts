export const isDatabaseSchemaReady = (
  schema:
    | {
        nodes_ready?: boolean;
        readings_ready?: boolean;
        alerts_ready?: boolean;
        alert_ack_user_column_ready?: boolean;
        alert_events_ready?: boolean;
        auth_users_ready?: boolean;
        auth_sessions_ready?: boolean;
        app_users_ready?: boolean;
        user_sessions_ready?: boolean;
        node_permissions_ready?: boolean;
        push_device_registrations_ready?: boolean;
        push_tasks_ready?: boolean;
        commands_ready?: boolean;
        command_deadline_column_ready?: boolean;
      }
    | undefined,
): boolean =>
  Boolean(
    schema?.nodes_ready &&
    schema.readings_ready &&
    schema.alerts_ready &&
    schema.alert_ack_user_column_ready &&
    schema.alert_events_ready &&
    schema.auth_users_ready &&
    schema.auth_sessions_ready &&
    schema.app_users_ready &&
    schema.user_sessions_ready &&
    schema.node_permissions_ready &&
    schema.push_device_registrations_ready &&
    schema.push_tasks_ready &&
    schema.commands_ready &&
    schema.command_deadline_column_ready,
  );
