export const evaluateHumidityAlert = (input: {
  humidity: number;
  sensorOk: boolean;
  activeStatus: "open" | "ack" | null;
}): "none" | "open" | "resolve" => {
  if (
    !input.sensorOk ||
    !Number.isFinite(input.humidity) ||
    input.humidity < 0 ||
    input.humidity > 100
  ) {
    return "none";
  }

  if (input.activeStatus === null) {
    return input.humidity > 80 ? "open" : "none";
  }

  return input.humidity < 70 ? "resolve" : "none";
};
