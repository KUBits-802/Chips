import { eq } from "drizzle-orm";
import { normalizeUsername } from "@chips/core";
import type { Db } from "./db/client.ts";
import { accounts, type AccountRow } from "./db/schema.ts";

export const findAccountByUsername = async (db: Db, username: string): Promise<AccountRow | undefined> =>
  (await db.select().from(accounts).where(eq(accounts.username, normalizeUsername(username))).limit(1))[0];

export const findAccountById = async (db: Db, id: string): Promise<AccountRow | undefined> =>
  (await db.select().from(accounts).where(eq(accounts.id, id)).limit(1))[0];

/**
 * Create the first admin when none exists. Idempotent: the unique username
 * makes concurrent or repeated starts converge to one admin.
 */
export const ensureBootstrapAdmin = async (
  db: Db,
  admin: { username: string; password: string },
): Promise<"created" | "exists"> => {
  const existing = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.role, "admin")).limit(1);
  if (existing.length > 0) return "exists";
  const inserted = await db
    .insert(accounts)
    .values({
      username: normalizeUsername(admin.username),
      passwordHash: await Bun.password.hash(admin.password),
      role: "admin",
      status: "active",
    })
    .onConflictDoNothing()
    .returning({ id: accounts.id });
  return inserted.length > 0 ? "created" : "exists";
};
