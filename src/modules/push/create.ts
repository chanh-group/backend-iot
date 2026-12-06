import type { createDbClient } from "../../infrastructure/db/client.ts";
import { PgPushRepository } from "./pg.ts";
import { PushService } from "./service.ts";
import { createFcmTokenCipher } from "./token-cipher.ts";

export const createPushServiceForDatabase = (
  db: ReturnType<typeof createDbClient>["db"],
  encryptionKey: string,
) => new PushService(new PgPushRepository(db), createFcmTokenCipher(encryptionKey));
