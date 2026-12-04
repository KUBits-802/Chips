import { and, eq, inArray, sql } from "drizzle-orm";
import { normalizeUsername } from "@chips/core";
import type { Db, Tx } from "./db/client.ts";
import { accounts, ledgerBalances, type AccountRow } from "./db/schema.ts";

export const findAccountByUsername = async (db: Db, username: string): Promise<AccountRow | undefined> =>
  (await db.select().from(accounts).where(eq(accounts.username, normalizeUsername(username))).limit(1))[0];

export const findAccountById = async (db: Db, id: string): Promise<AccountRow | undefined> =>
  (await db.select().from(accounts).where(eq(accounts.id, id)).limit(1))[0];

/**
 * Every approved Player that holds (or could hold) a Balance — role `player`, status active or
 * frozen, Admins and system accounts out — joined with their Balance (0 when there is none yet).
 * This one population feeds the Balance Leaderboard, the season-end standings snapshot and the
 * admin players list; add `.orderBy(...)` per caller.
 */
export const playersWithBalances = (handle: Db | Tx) =>
  handle
    .select({
      id: accounts.id,
      username: accounts.username,
      status: accounts.status,
      balance: sql<number>`coalesce(${ledgerBalances.balance}, 0)::float8`,
    })
    .from(accounts)
    .leftJoin(ledgerBalances, eq(ledgerBalances.account, sql`${accounts.id}::text`))
    .where(and(eq(accounts.role, "player"), inArray(accounts.status, ["active", "frozen"])));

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
