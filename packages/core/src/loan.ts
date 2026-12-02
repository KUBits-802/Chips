import { parseAmount } from "./ledger.ts";
import { normalizeUsername } from "./auth.ts";
import { err, ok, type Result } from "./result.ts";

/**
 * Loan contracts, pure. A Loan contract is `offered`, then `active` once the Borrower signs, then `repaid`;
 * or `declined` / `cancelled` before signing; or `written_off` when its Season ends.
 * `overdue` is never stored: it is worked out from the due date, the remaining amount and a clock.
 */

export const MAX_INTEREST_PERCENT = 50;
export const TERMS_MAX_LENGTH = 1000;

/** Audit events the loan module writes itself (the Ledger writes `chips.loan_disbursed` / `chips.loan_repaid`). */
export const LOAN_AUDIT_KINDS = [
  "loan.offered",
  "loan.signed",
  "loan.declined",
  "loan.cancelled",
  "loan.repaid",
  "loan.written_off",
] as const;

export type LoanStatus = "offered" | "active" | "repaid" | "declined" | "cancelled" | "written_off";
/** What a person sees: the stored status, or `overdue` for an active loan past its due date. */
export type LoanDisplayStatus = LoanStatus | "overdue";

/**
 * Total owed rounds the interest UP to a whole chip: a Borrower never owes a fraction, and the Lender
 * is never short-changed by rounding. 33 at 10% is 33 + ceil(3.3) = 37. Whole percents only.
 * Integer arithmetic throughout (principal <= 1e12, percent <= 50, so the product is a safe integer).
 */
export const interestAmount = (principal: number, interestPercent: number): number => {
  const scaled = principal * interestPercent;
  const remainder = scaled % 100;
  return (scaled - remainder) / 100 + (remainder > 0 ? 1 : 0);
};

export const totalOwed = (principal: number, interestPercent: number): number =>
  principal + interestAmount(principal, interestPercent);

/** The slice of a loan the rules need. */
export type LoanState = {
  readonly status: LoanStatus;
  readonly lenderId: string;
  readonly borrowerId: string;
  readonly borrowerUsername: string;
  readonly totalOwed: number;
  /** Chips repaid so far. */
  readonly repaid: number;
  readonly dueAt: Date | null;
};

export const remaining = (loan: Pick<LoanState, "totalOwed" | "repaid">): number => loan.totalOwed - loan.repaid;

/** Past the due date with something left to repay. A due date of "now" is not yet overdue. */
export const isOverdue = (loan: Pick<LoanState, "status" | "totalOwed" | "repaid" | "dueAt">, now: Date): boolean =>
  loan.status === "active" && loan.dueAt !== null && now.getTime() > loan.dueAt.getTime() && remaining(loan) > 0;

export const displayStatus = (loan: Pick<LoanState, "status" | "totalOwed" | "repaid" | "dueAt">, now: Date): LoanDisplayStatus =>
  isOverdue(loan, now) ? "overdue" : loan.status;

// ---- Offer ----------------------------------------------------------------------------------

export type LoanOffer = {
  /** Normalized username. */
  readonly borrower: string;
  readonly principal: number;
  readonly interestPercent: number;
  readonly totalOwed: number;
  readonly dueAt: Date | null;
  readonly terms: string;
};

export type LoanOfferError =
  | { readonly kind: "borrower_required" }
  | { readonly kind: "invalid_amount" }
  | { readonly kind: "invalid_interest" }
  | { readonly kind: "invalid_due_date" }
  | { readonly kind: "terms_too_long" };

/** Parse the Lender's input. Everything arrives untyped (JSON): check each field. */
export const parseLoanOffer = (
  raw: { borrower?: unknown; principal?: unknown; interestPercent?: unknown; dueAt?: unknown; terms?: unknown },
  now: Date,
): Result<LoanOffer, LoanOfferError> => {
  const borrower = typeof raw.borrower === "string" ? normalizeUsername(raw.borrower) : "";
  if (borrower === "") return err({ kind: "borrower_required" });

  const principal = parseAmount(raw.principal);
  if (!principal.ok) return err(principal.error);

  const interestPercent = raw.interestPercent === undefined ? 0 : raw.interestPercent;
  if (
    typeof interestPercent !== "number" ||
    !Number.isInteger(interestPercent) ||
    interestPercent < 0 ||
    interestPercent > MAX_INTEREST_PERCENT
  ) {
    return err({ kind: "invalid_interest" });
  }

  const total = totalOwed(principal.value, interestPercent);

  let dueAt: Date | null = null;
  if (raw.dueAt !== undefined && raw.dueAt !== null) {
    const parsed = typeof raw.dueAt === "string" ? new Date(raw.dueAt) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= now.getTime()) return err({ kind: "invalid_due_date" });
    dueAt = parsed;
  }

  const terms = raw.terms === undefined || raw.terms === null ? "" : typeof raw.terms === "string" ? raw.terms.trim() : null;
  if (terms === null) return err({ kind: "terms_too_long" });
  if ([...terms].length > TERMS_MAX_LENGTH) return err({ kind: "terms_too_long" });

  return ok({ borrower, principal: principal.value, interestPercent, totalOwed: total, dueAt, terms });
};

// ---- State changes ----------------------------------------------------------------------------

export type LoanActionError =
  | { readonly kind: "not_borrower" }
  | { readonly kind: "not_lender" }
  | { readonly kind: "not_offered" }
  | { readonly kind: "not_active" }
  | { readonly kind: "signature_mismatch" };

/**
 * The Borrower signs by typing their username exactly. Only spaces around it are forgiven
 * (phone keyboards add them); a different case is a different word.
 */
export const signLoan = (
  loan: LoanState,
  input: { actorId: string; typed: unknown; now: Date },
): Result<{ status: "active"; borrowerSignedAt: Date }, LoanActionError> => {
  if (input.actorId !== loan.borrowerId) return err({ kind: "not_borrower" });
  if (loan.status !== "offered") return err({ kind: "not_offered" });
  if (typeof input.typed !== "string" || input.typed.trim() !== loan.borrowerUsername) return err({ kind: "signature_mismatch" });
  return ok({ status: "active", borrowerSignedAt: input.now });
};

export const declineLoan = (loan: LoanState, actorId: string): Result<{ status: "declined" }, LoanActionError> => {
  if (actorId !== loan.borrowerId) return err({ kind: "not_borrower" });
  if (loan.status !== "offered") return err({ kind: "not_offered" });
  return ok({ status: "declined" });
};

export const cancelLoan = (loan: LoanState, actorId: string): Result<{ status: "cancelled" }, LoanActionError> => {
  if (actorId !== loan.lenderId) return err({ kind: "not_lender" });
  if (loan.status !== "offered") return err({ kind: "not_offered" });
  return ok({ status: "cancelled" });
};

export type RepaymentPlan = {
  readonly amount: number;
  /** Total repaid after this payment. */
  readonly repaid: number;
  readonly remaining: number;
  readonly status: "active" | "repaid";
  /** True when this payment clears the loan (the gold celebration). */
  readonly completes: boolean;
};

export type RepaymentError =
  | LoanActionError
  | { readonly kind: "invalid_amount" }
  | { readonly kind: "exceeds_remaining"; readonly remaining: number };

export const planRepayment = (loan: LoanState, actorId: string, rawAmount: unknown): Result<RepaymentPlan, RepaymentError> => {
  if (actorId !== loan.borrowerId) return err({ kind: "not_borrower" });
  if (loan.status !== "active") return err({ kind: "not_active" });
  const amount = parseAmount(rawAmount);
  if (!amount.ok) return err(amount.error);
  const left = remaining(loan);
  if (amount.value > left) return err({ kind: "exceeds_remaining", remaining: left });
  const repaid = loan.repaid + amount.value;
  const completes = repaid === loan.totalOwed;
  return ok({ amount: amount.value, repaid, remaining: left - amount.value, status: completes ? "repaid" : "active", completes });
};

/**
 * What the end of a Season does to a loan: an offer is cancelled, an active (or overdue) loan is written off,
 * a loan that is already closed is left alone (null).
 */
export const closeLoanAtSeasonEnd = (loan: Pick<LoanState, "status">): { status: "cancelled" | "written_off" } | null => {
  if (loan.status === "offered") return { status: "cancelled" };
  if (loan.status === "active") return { status: "written_off" };
  return null;
};
