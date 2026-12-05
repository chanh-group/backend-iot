import type { Reading } from "../repository.ts";

export type ReadingDto = Omit<Reading, "id" | "receivedAt"> & {
  id: string;
  receivedAt: string;
};

export const toReadingDto = (reading: Reading): ReadingDto => ({
  id: reading.id.toString(),
  nodeId: reading.nodeId,
  temperature: reading.temperature,
  humidity: reading.humidity,
  gas: reading.gas,
  fan: reading.fan,
  buzzer: reading.buzzer,
  mode: reading.mode,
  state: reading.state,
  sensorOk: reading.sensorOk,
  rssi: reading.rssi,
  uptime: reading.uptime,
  receivedAt: reading.receivedAt,
});
