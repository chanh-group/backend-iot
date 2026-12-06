import type { createDbClient } from "../../infrastructure/db/client.ts";
import { PgPushRepository } from "./pg.ts";
import { PushService } from "./service.ts";
import { createFcmTokenCipher } from "./token-cipher.ts";
import type { FcmAccessTokenProvider } from "./fcm.ts";
import { createPushWorker, type PushWorkerReporter } from "./worker.ts";
import { PgPushWorkerRepository } from "./worker-pg.ts";

export const createPushServiceForDatabase = (
  db: ReturnType<typeof createDbClient>["db"],
  encryptionKey: string,
) => new PushService(new PgPushRepository(db), createFcmTokenCipher(encryptionKey));

// oxlint-disable-next-line one-var -- Worker factory is separate from the registration-service factory.
export const createPushWorkerForDatabase = (input: {
  db: ReturnType<typeof createDbClient>["db"];
  encryptionKey: string;
  projectId: string;
  accessTokenProvider: FcmAccessTokenProvider;
  reporter?: PushWorkerReporter;
}) =>
  createPushWorker({
    repository: new PgPushWorkerRepository(input.db),
    projectId: input.projectId,
    accessTokenProvider: input.accessTokenProvider,
    cipher: createFcmTokenCipher(input.encryptionKey),
    reporter: input.reporter,
  });
