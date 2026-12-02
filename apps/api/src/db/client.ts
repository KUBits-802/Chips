import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof drizzle<typeof schema>>;
/** The handle inside `db.transaction(async (tx) => ...)`. Anything that writes the Ledger or Audit log takes this. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbHandle = { readonly db: Db; readonly close: () => Promise<void> };

const MIGRATIONS = new URL("../../drizzle", import.meta.url).pathname;

export const connectDb = (url: string): DbHandle => {
  const sql = postgres(url, { onnotice: () => {} });
  return { db: drizzle(sql, { schema }), close: () => sql.end() };
};

export const runMigrations = (db: Db): Promise<void> => migrate(db, { migrationsFolder: MIGRATIONS });
