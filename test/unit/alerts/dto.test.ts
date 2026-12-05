import { describe, expect, test } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { AlertsRequestDto } from "../../../src/modules/alerts/dto/request.ts";

describe("alert request DTO", () => {
  test("encodes validated date filters as UTC ISO strings", () => {
    expect(
      JSON.stringify(
        Value.Encode(AlertsRequestDto.ListQuery, {
          from: new Date("2026-01-01T00:00:00.000Z"),
        }),
      ),
    ).toBe('{"from":"2026-01-01T00:00:00.000Z"}');
  });
});
