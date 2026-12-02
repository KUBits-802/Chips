import { asc, eq } from "drizzle-orm";
import { decideSignup, normalizeUsername, type SignupDecision, type SignupDecisionError, type Result } from "@chips/core";
import { recordAuditEvent } from "./audit.ts";
import type { Db } from "./db/client.ts";
import { accounts, type AccountRow } from "./db/schema.ts";
import { mintStartingBalance } from "./season-start.ts";
import { currentSeason } from "./seasons.ts";

/** Create a pending player and its `account.signed_up` event atomically. Null when the username is taken. */
export const createPendingPlayer = async (
  db: Db,
  input: { username: string; password: string },
): Promise<AccountRow | null> => {
  const passwordHash = await Bun.password.hash(input.password);
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(accounts)
      .values({ username: normalizeUsername(input.username), passwordHash, role: "player", status: "pending" })
      .onConflictDoNothing()
      .returning();
    if (!created) return null;
    await recordAuditEvent(tx, {
      kind: "account.signed_up",
      actorId: created.id,
      subjectId: created.id,
      payload: { username: created.username },
    });
    return created;
  });
};

export const listPendingSignups = (db: Db) =>
  db
    .select({ id: accounts.id, username: accounts.username, createdAt: accounts.createdAt })
    .from(accounts)
    .where(eq(accounts.status, "pending"))
    .orderBy(asc(accounts.createdAt), asc(accounts.id));

export type DecideOutcome = Result<{ username: string; status: "active" | "rejected" }, SignupDecisionError | { kind: "not_found" }>;

/** Approval or rejection of a pending signup, with its Audit event, in one transaction. */
export const applySignupDecision = (
  db: Db,
  input: { accountId: string; adminId: string; decision: SignupDecision; reason: string },
): Promise<DecideOutcome> =>
  db.transaction(async (tx): Promise<DecideOutcome> => {
    const [target] = await tx.select().from(accounts).where(eq(accounts.id, input.accountId)).for("update");
    if (!target || target.role !== "player") return { ok: false, error: { kind: "not_found" } };
    const next = decideSignup(target.status, input.decision);
    if (!next.ok) return next;
    await tx.update(accounts).set({ status: next.value }).where(eq(accounts.id, target.id));
    await recordAuditEvent(tx, {
      kind: input.decision === "approve" ? "account.approved" : "account.rejected",
      actorId: input.adminId,
      subjectId: target.id,
      reason: input.reason,
      payload: { username: target.username },
    });
    // A Player approved during an active Season starts with the Starting balance like everyone else.
    const season = input.decision === "approve" ? await currentSeason(tx) : null;
    if (season) {
      await mintStartingBalance(tx, {
        playerId: target.id,
        adminId: input.adminId,
        reason: input.reason,
        amount: season.startingBalance,
      });
    }
    return { ok: true, value: { username: target.username, status: next.value } };
  });
