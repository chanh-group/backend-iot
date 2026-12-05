import { validateTelemetry, type Telemetry } from "../../telemetry/validate.ts";

export interface ReadingStore {
  saveIfActive: (telemetry: Telemetry, receivedAt: Date) => Promise<boolean>;
}

export type IngestReadingResult =
  | { status: "saved"; receivedAt: Date }
  | { status: "ignored"; reason: "unknown_or_inactive_node" }
  | { status: "rejected"; reason: string };

export const createIngestReading =
  (store: ReadingStore) =>
  async (topic: string, payload: Uint8Array, receivedAt: Date): Promise<IngestReadingResult> => {
    const validation = validateTelemetry(topic, payload);
    if (!validation.ok) {
      return { status: "rejected", reason: validation.error };
    }

    // oxlint-disable-next-line one-var -- Persist only after successful payload validation.
    const saved = await store.saveIfActive(validation.telemetry, receivedAt);
    return saved
      ? { status: "saved", receivedAt }
      : { status: "ignored", reason: "unknown_or_inactive_node" };
  };
