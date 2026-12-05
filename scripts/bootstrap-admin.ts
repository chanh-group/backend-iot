import { sql } from "drizzle-orm";
import { createDbClient } from "../src/infrastructure/db/client.ts";
import * as schema from "../src/infrastructure/db/schema.ts";

const secret = async (prompt: string): Promise<string> => {
    if (!process.stdin.isTTY) {
      throw new Error("Bootstrap requires an interactive terminal; no-echo stdin is required");
    }
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    return new Promise((resolve, reject) => {
      let value = "";
      const finish = (error?: Error) => {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.removeAllListeners("data");
        process.stdout.write("\n");
        if (error) {
          reject(error);
        } else {
          resolve(value);
        }
      };
      process.stdin.on("data", (chunk: Buffer) => {
        for (const byte of chunk) {
          if (byte === 3) {
            return finish(new Error("Bootstrap cancelled"));
          }
          if (byte === 13 || byte === 10) {
            return finish();
          }
          if (byte === 127 || byte === 8) {
            value = value.slice(0, -1);
          } else if (byte >= 32 && byte <= 126) {
            value += String.fromCharCode(byte);
          } else if (byte > 126) {
            return finish(new Error("Bootstrap accepts printable ASCII input only"));
          }
        }
      });
    });
  },
  main = async () => {
    const username = (await secret("Admin username: ")).trim(),
      password = await secret("Admin password (minimum 14 characters): "),
      databaseUrl = Bun.env.DATABASE_URL;
    if (
      !/^[A-Za-z0-9._-]{3,128}$/.test(username) ||
      password.length < 14 ||
      password.length > 256
    ) {
      throw new Error("Invalid username or password length");
    }
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required");
    }
    {
      const database = createDbClient(databaseUrl);
      try {
        await database.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(741920661)`);
          const [existing] = await tx
            .select({ id: schema.adminUsers.id })
            .from(schema.adminUsers)
            .limit(1);
          if (existing) {
            throw new Error("An admin already exists; bootstrap refuses to create another");
          }
          await tx.insert(schema.adminUsers).values({
            username,
            passwordHash: await Bun.password.hash(password, {
              algorithm: "argon2id",
            }),
          });
        });
        process.stdout.write("Admin bootstrapped.\n");
      } finally {
        await database.client.end();
      }
    }
  };

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Bootstrap failed"}\n`);
  process.exitCode = 1;
});
