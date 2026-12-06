import { describe, expect, test } from "bun:test";
import { createFcmTokenCipher } from "../../../src/modules/push/token-cipher.ts";

describe("FCM token encryption", () => {
  test("encrypts with a fresh AES-GCM nonce and decrypts only with the configured key", async () => {
    const secret = Buffer.alloc(32, 7).toString("base64url"),
      cipher = createFcmTokenCipher(secret),
      first = await cipher.encrypt("private-fcm-token"),
      second = await cipher.encrypt("private-fcm-token");
    expect(first).not.toBe(second);
    expect(first).not.toContain("private-fcm-token");
    expect(await cipher.decrypt(first)).toBe("private-fcm-token");
    await expect(
      createFcmTokenCipher(Buffer.alloc(32, 8).toString("base64url")).decrypt(first),
    ).rejects.toThrow();
  });

  test("rejects absent or malformed encryption keys and damaged ciphertext", async () => {
    expect(() => createFcmTokenCipher("")).toThrow();
    expect(() => createFcmTokenCipher(Buffer.alloc(16, 1).toString("base64url"))).toThrow();
    await expect(
      createFcmTokenCipher(Buffer.alloc(32, 1).toString("base64url")).decrypt("bad"),
    ).rejects.toThrow();
  });
});
