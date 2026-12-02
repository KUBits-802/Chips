import { ensureBootstrapAdmin } from "./accounts.ts";
import { runMigrations, type Db } from "./db/client.ts";

/** What runs on every boot, in production and in the test harness alike. */
export const prepareDatabase = async (
  db: Db,
  admin: { username: string; password: string },
): Promise<"created" | "exists"> => {
  await runMigrations(db);
  return ensureBootstrapAdmin(db, admin);
};
