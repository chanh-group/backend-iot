import type { alerts } from "../../infrastructure/db/schema.ts";

export type Alert = typeof alerts.$inferSelect;
export type AlertListItem = Alert & { cursorCreatedAt: string };
export type AlertStatus = "open" | "ack" | "resolved";

export interface AlertsRepository {
  list: (input: {
    nodeId?: string;
    status?: AlertStatus;
    from?: Date;
    to?: Date;
    limit: number;
    cursor?: { createdAt: string; id: string };
  }) => Promise<AlertListItem[]>;
  acknowledge: (id: string, adminId: string) => Promise<Alert | null>;
}
