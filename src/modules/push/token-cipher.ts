const decodeSecret = (secret: string) => {
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(secret, "base64url");
  } catch {
    throw new Error("FCM_TOKEN_ENCRYPTION_KEY must be a base64url-encoded 32-byte key");
  }
  if (bytes.byteLength !== 32 || Buffer.from(bytes).toString("base64url") !== secret) {
    throw new Error("FCM_TOKEN_ENCRYPTION_KEY must be a base64url-encoded 32-byte key");
  }
  return bytes;
};

// oxlint-disable-next-line one-var -- This is the public cipher factory, separate from its private key parser.
export const createFcmTokenCipher = (secret: string) => {
  const keyBytes = decodeSecret(secret),
    rawKey = new ArrayBuffer(32),
    rawKeyBytes = new Uint8Array(rawKey);
  rawKeyBytes.set(keyBytes);
  // oxlint-disable-next-line one-var -- The imported key promise follows raw key initialization.
  const key = crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);

  return {
    encrypt: async (token: string) => {
      const iv = crypto.getRandomValues(new Uint8Array(12)),
        encrypted = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          await key,
          new TextEncoder().encode(token),
        );
      return Buffer.concat([iv, Buffer.from(encrypted)]).toString("base64url");
    },
    decrypt: async (ciphertext: string) => {
      const bytes = Buffer.from(ciphertext, "base64url"),
        iv = Uint8Array.from(bytes.subarray(0, 12)),
        encrypted = Uint8Array.from(bytes.subarray(12));
      if (bytes.byteLength < 29 || Buffer.from(bytes).toString("base64url") !== ciphertext) {
        throw new Error("Invalid encrypted FCM token");
      }
      // oxlint-disable-next-line one-var -- Plaintext exists only in this decrypt operation.
      const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await key, encrypted);
      return new TextDecoder().decode(plaintext);
    },
  };
};
