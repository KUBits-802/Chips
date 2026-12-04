import {
  accountFromKey,
  parseAmount,
  type AccountKey,
  type InvalidAmount,
  type TransactionCommand,
  type TransactionKind,
} from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";

/** Admin chip control: Grants, Removals and Reversals as Ledger commands. Pure. */

export type ReasonRequired = { readonly kind: "reason_required" };

type AdminChipInput = { readonly adminId: string; readonly playerId: string; readonly amount: number; readonly reason: string };

const requireReason = (reason: string): Result<string, ReasonRequired> => {
  const trimmed = reason.trim();
  return trimmed ? ok(trimmed) : err({ kind: "reason_required" });
};

/** Grant: `amount` chips from Mint to the Player. */
export const planGrant = (input: AdminChipInput): Result<TransactionCommand, InvalidAmount | ReasonRequired> => {
  const amount = parseAmount(input.amount);
  if (!amount.ok) return amount;
  const reason = requireReason(input.reason);
  if (!reason.ok) return reason;
  return ok({
    kind: "admin_grant",
    actorId: input.adminId,
    reason: reason.value,
    entries: [
      { account: { kind: "mint" }, amount: -amount.value },
      { account: { kind: "player", id: input.playerId }, amount: amount.value },
    ],
  });
};

/** Removal: `amount` chips from the Player to Burn. The Ledger refuses it when the Balance is too low. */
export const planRemoval = (input: AdminChipInput): Result<TransactionCommand, InvalidAmount | ReasonRequired> => {
  const amount = parseAmount(input.amount);
  if (!amount.ok) return amount;
  const reason = requireReason(input.reason);
  if (!reason.ok) return reason;
  return ok({
    kind: "admin_removal",
    actorId: input.adminId,
    reason: reason.value,
    entries: [
      { account: { kind: "player", id: input.playerId }, amount: -amount.value },
      { account: { kind: "burn" }, amount: amount.value },
    ],
  });
};

/** A stored Transaction as read back from the Ledger: entries keyed by account key. */
export type OriginalTransaction = {
  readonly id: string;
  readonly kind: TransactionKind;
  readonly entries: readonly { readonly account: AccountKey; readonly amount: number }[];
};

export type ReversalError = ReasonRequired | { readonly kind: "already_reversed" };

/**
 * Reversal: a new Transaction whose Entries are the stored Entries with every sign flipped.
 * It never looks at the original's kind, so it works for kinds that do not exist yet.
 * The Ledger still judges the result (no negative Balance); the caller supplies
 * whether the original already has a Reversal.
 */
export const planReversal = (input: {
  readonly original: OriginalTransaction;
  readonly alreadyReversed: boolean;
  readonly adminId: string;
  readonly reason: string;
}): Result<TransactionCommand, ReversalError> => {
  if (input.alreadyReversed) return err({ kind: "already_reversed" });
  const reason = requireReason(input.reason);
  if (!reason.ok) return reason;
  return ok({
    kind: "reversal",
    actorId: input.adminId,
    reason: reason.value,
    reverses: input.original.id,
    entries: input.original.entries.map((e) => ({ account: accountFromKey(e.account), amount: -e.amount })),
  });
};
