import { normalizeUsername } from "./auth.ts";
import { parseAmount, type GameTag, type InvalidAmount } from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";
import { normalizeGameTag, type GameTagError } from "./transfer.ts";

/**
 * Payment requests. Pure: the clock is a parameter, never read here.
 * Each Payer's share is its own state machine: pending -> paid | declined | expired | cancelled.
 * "Expired" is derived from the creation time (`shareStatus`), so a share past 24 hours is
 * refused whether or not anything ever wrote `expired` to storage.
 */

export const REQUEST_AUDIT_KINDS = [
  "request.created",
  "request.paid",
  "request.declined",
  "request.cancelled",
  "request.expired",
] as const;

export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_REQUEST_PAYERS = 10;

export type ShareStatus = "pending" | "paid" | "declined" | "expired" | "cancelled";
export type ShareAction = "pay" | "decline" | "cancel";

export const requestExpiresAt = (createdAt: Date): Date => new Date(createdAt.getTime() + REQUEST_TTL_MS);

export type ShareState = { readonly status: ShareStatus; readonly createdAt: Date };

/** The status a person sees now. A pending share at or past 24 hours is expired. */
export const shareStatus = (share: ShareState, now: Date): ShareStatus =>
  share.status === "pending" && now.getTime() >= requestExpiresAt(share.createdAt).getTime() ? "expired" : share.status;

export type ShareClosed =
  | { readonly kind: "already_paid" }
  | { readonly kind: "already_declined" }
  | { readonly kind: "request_cancelled" }
  | { readonly kind: "request_expired" };

/** Only a pending share moves. Returns the status it moves to, or why it is closed. */
export const decideShare = (share: ShareState, action: ShareAction, now: Date): Result<ShareStatus, ShareClosed> => {
  switch (shareStatus(share, now)) {
    case "pending":
      return ok(action === "pay" ? "paid" : action === "decline" ? "declined" : "cancelled");
    case "paid":
      return err({ kind: "already_paid" });
    case "declined":
      return err({ kind: "already_declined" });
    case "cancelled":
      return err({ kind: "request_cancelled" });
    case "expired":
      return err({ kind: "request_expired" });
  }
};

export type RequestInput = {
  /** Normalized usernames, no duplicates, never the requester. */
  readonly payers: readonly string[];
  /** Chips asked of each Payer. */
  readonly amount: number;
  readonly gameTag: GameTag;
};

export type RequestInputError =
  | { readonly kind: "payers_required" }
  | { readonly kind: "too_many_payers" }
  | { readonly kind: "cannot_request_from_self" }
  | GameTagError
  | InvalidAmount;

/** Parse the body of a new request. Same Game tag and amount rules as a game transfer. */
export const parseRequestInput = (
  raw: { payers: readonly string[]; amount: unknown; gameTag: string },
  requesterUsername: string,
): Result<RequestInput, RequestInputError> => {
  const payers = [...new Set(raw.payers.map(normalizeUsername).filter((name) => name !== ""))];
  if (payers.length === 0) return err({ kind: "payers_required" });
  if (payers.length > MAX_REQUEST_PAYERS) return err({ kind: "too_many_payers" });
  if (payers.includes(normalizeUsername(requesterUsername))) return err({ kind: "cannot_request_from_self" });
  const amount = parseAmount(raw.amount);
  if (!amount.ok) return amount;
  const gameTag = normalizeGameTag(raw.gameTag);
  if (!gameTag.ok) return gameTag;
  return ok({ payers, amount: amount.value, gameTag: gameTag.value });
};
