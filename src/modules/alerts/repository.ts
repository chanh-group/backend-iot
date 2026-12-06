import type { alerts } from "../../infrastructure/db/schema.ts";

export type Alert = typeof alerts.$inferSelect;
export type AlertListItem = Alert & { cursorCreatedAt: string };
export type AlertStatus = "open" | "ack" | "resolved";
export interface AlertActor {
  id: string;
  role: "admin" | "user";
}

export interface AlertsRepository {
  list: (input: {
    nodeId?: string;
    status?: AlertStatus;
    from?: Date;
    to?: Date;
    limit: number;
    cursor?: { createdAt: string; id: string };
    userId?: string;
  }) => Promise<AlertListItem[]>;
  acknowledge: (
    id: string,
    actor: AlertActor,
  ) => Promise<{ alert: Alert; changed: boolean } | null>;
}
