import { validateTelemetry, type Telemetry } from "../../telemetry/validate.ts";

export interface ReadingStore {
  saveIfActive(telemetry: Telemetry, receivedAt: Date): Promise<boolean>;
}

export type IngestReadingResult =
  | { status: "saved"; receivedAt: Date }
  | { status: "ignored"; reason: "unknown_or_inactive_node" }
  | { status: "rejected"; reason: string };

export function createIngestReading(store: ReadingStore) {
  return async (
    topic: string,
    payload: Uint8Array,
    receivedAt: Date,
  ): Promise<IngestReadingResult> => {
    const validation = validateTelemetry(topic, payload);
    if (!validation.ok) return { status: "rejected", reason: validation.error };

    const saved = await store.saveIfActive(validation.telemetry, receivedAt);
    return saved
      ? { status: "saved", receivedAt }
      : { status: "ignored", reason: "unknown_or_inactive_node" };
  };
}
