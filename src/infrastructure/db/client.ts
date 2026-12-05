import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export const createDbClient = (connectionString: string) => {
  const client = postgres(connectionString);
  return { client, db: drizzle(client, { schema }) };
};
