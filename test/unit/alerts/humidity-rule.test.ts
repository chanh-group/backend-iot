import { describe, expect, test } from "bun:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import { alerts } from "../../../src/infrastructure/db/schema.ts";
import { evaluateHumidityAlert } from "../../../src/modules/alerts/humidity-rule.ts";

describe("humidity alerts", () => {
  test("stores alert history and enforces one active alert per node and type", () => {
    const config = getTableConfig(alerts);

    expect(config.columns.map((column) => column.name)).toEqual([
      "id",
      "node_id",
      "type",
      "value",
      "status",
      "created_at",
      "acknowledged_at",
      "acknowledged_by",
      "acknowledged_by_user_id",
      "resolved_at",
    ]);
    expect(
      config.indexes.find((entry) => entry.config.name === "alerts_one_active_per_node_type_idx")
        ?.config,
    ).toMatchObject({
      unique: true,
    });
    expect(config.foreignKeys.map((foreignKey) => foreignKey.reference())).toHaveLength(3);
  });
});

describe("evaluateHumidityAlert", () => {
  test("opens only above 80 when there is no active alert", () => {
    expect(
      evaluateHumidityAlert({
        humidity: 80,
        sensorOk: true,
        activeStatus: null,
      }),
    ).toBe("none");
    expect(
      evaluateHumidityAlert({
        humidity: 80.1,
        sensorOk: true,
        activeStatus: null,
      }),
    ).toBe("open");
  });

  test("resolves open or acknowledged alerts only below 70", () => {
    expect(
      evaluateHumidityAlert({
        humidity: 70,
        sensorOk: true,
        activeStatus: "open",
      }),
    ).toBe("none");
    expect(
      evaluateHumidityAlert({
        humidity: 69.9,
        sensorOk: true,
        activeStatus: "open",
      }),
    ).toBe("resolve");
    expect(
      evaluateHumidityAlert({
        humidity: 69.9,
        sensorOk: true,
        activeStatus: "ack",
      }),
    ).toBe("resolve");
  });

  test("keeps active alerts through the hysteresis band and at 80", () => {
    for (const activeStatus of ["open", "ack"] as const) {
      for (const humidity of [70, 75, 80]) {
        expect(evaluateHumidityAlert({ humidity, sensorOk: true, activeStatus })).toBe("none");
      }
    }
  });

  test("does not open or resolve for invalid sensor readings", () => {
    for (const humidity of [69, 81]) {
      expect(
        evaluateHumidityAlert({
          humidity,
          sensorOk: false,
          activeStatus: null,
        }),
      ).toBe("none");
      expect(
        evaluateHumidityAlert({
          humidity,
          sensorOk: false,
          activeStatus: "open",
        }),
      ).toBe("none");
    }

    for (const humidity of [Number.NaN, Number.POSITIVE_INFINITY, -0.1, 100.1]) {
      expect(evaluateHumidityAlert({ humidity, sensorOk: true, activeStatus: null })).toBe("none");
      expect(
        evaluateHumidityAlert({
          humidity,
          sensorOk: true,
          activeStatus: "ack",
        }),
      ).toBe("none");
    }
  });
});
