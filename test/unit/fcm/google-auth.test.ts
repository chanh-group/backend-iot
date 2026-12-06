import { describe, expect, test } from "bun:test";
import { createFcmAccessTokenProvider } from "../../../src/infrastructure/fcm/google-auth.ts";

describe("FCM Google ADC access-token provider", () => {
  test("constructs GoogleAuth with its ADC defaults", () => {
    expect(typeof createFcmAccessTokenProvider().getAccessToken).toBe("function");
  });

  test("returns the access token produced by GoogleAuth", async () => {
    const provider = createFcmAccessTokenProvider({
      getAccessToken: async () => "adc-access-token",
    });

    expect(await provider.getAccessToken()).toBe("adc-access-token");
  });

  test("fails explicitly when GoogleAuth returns no access token", async () => {
    const provider = createFcmAccessTokenProvider({
      getAccessToken: async () => null,
    });

    await expect(provider.getAccessToken()).rejects.toThrow(
      "Google ADC returned no access token for FCM",
    );
  });

  test("propagates ADC errors", async () => {
    const provider = createFcmAccessTokenProvider({
      getAccessToken: async () => {
        throw new Error("ADC unavailable");
      },
    });

    await expect(provider.getAccessToken()).rejects.toThrow("ADC unavailable");
  });
});
