import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof drizzle<typeof schema>>;
export type DbHandle = { readonly db: Db; readonly close: () => Promise<void> };

const MIGRATIONS = new URL("../../drizzle", import.meta.url).pathname;

export const connectDb = (url: string): DbHandle => {
  const sql = postgres(url, { onnotice: () => {} });
  return { db: drizzle(sql, { schema }), close: () => sql.end() };
};

export const runMigrations = (db: Db): Promise<void> => migrate(db, { migrationsFolder: MIGRATIONS });
