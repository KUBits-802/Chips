import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Elysia, t } from "elysia";
import {
  cancelLoan,
  checkChipAction,
  closeLoanAtSeasonEnd,
  declineLoan,
  displayStatus,
  move,
  parseLoanOffer,
  planRepayment,
  remaining,
  signLoan,
  type LoanDisplayStatus,
  type LoanState,
  type LoanStatus,
} from "@chips/core";
import type { Deps } from "./app.ts";
import { memberGuard, playerGuard, type CurrentSession } from "./guards.ts";
import { recordAuditEvent } from "./audit.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, loanRepayments, loans, type AccountRow, type LoanRow } from "./db/schema.ts";
import { systemClock } from "./daily-reward.ts";
import { postTransaction } from "./ledger.ts";
import { allowWrite, clientIp } from "./rate-limit.ts";
import { notify } from "./live.ts";
import { currentSeason } from "./seasons.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---- Views ----------------------------------------------------------------------------------

export type LoanView = {
  id: string;
  lender: string;
  borrower: string;
  principal: number;
  interestPercent: number;
  /** Principal plus interest rounded up to a whole chip. */
  totalOwed: number;
  interest: number;
  repaid: number;
  remaining: number;
  dueAt: string | null;
  terms: string;
  /** The stored status. */
  status: LoanStatus;
  /** What to show: `overdue` replaces `active` when past due with something left. Computed with the app clock. */
  displayStatus: LoanDisplayStatus;
  overdue: boolean;
  /** The Lender signs by offering. */
  lenderSignedAt: string;
  borrowerSignedAt: string | null;
  closedAt: string | null;
};

export type RepaymentView = { id: number; amount: number; at: string };
export type LoanDetail = LoanView & { repayments: RepaymentView[] };

type Joined = { loan: LoanRow; lender: string; borrower: string };

const toView = ({ loan, lender, borrower }: Joined, now: Date): LoanView => {
  const state = { ...loan, dueAt: loan.dueAt };
  const shown = displayStatus(state, now);
  return {
    id: loan.id,
    lender,
    borrower,
    principal: loan.principal,
    interestPercent: loan.interestPercent,
    totalOwed: loan.totalOwed,
    interest: loan.totalOwed - loan.principal,
    repaid: loan.repaid,
    remaining: remaining(loan),
    dueAt: loan.dueAt?.toISOString() ?? null,
    terms: loan.terms,
    status: loan.status,
    displayStatus: shown,
    overdue: shown === "overdue",
    lenderSignedAt: loan.lenderSignedAt.toISOString(),
    borrowerSignedAt: loan.borrowerSignedAt?.toISOString() ?? null,
    closedAt: loan.closedAt?.toISOString() ?? null,
  };
};

const lenderAccount = alias(accounts, "lender");
const borrowerAccount = alias(accounts, "borrower");

const joinedSelect = (handle: Db | Tx) =>
  handle
    .select({ loan: loans, lender: lenderAccount.username, borrower: borrowerAccount.username })
    .from(loans)
    .innerJoin(lenderAccount, eq(lenderAccount.id, loans.lenderId))
    .innerJoin(borrowerAccount, eq(borrowerAccount.id, loans.borrowerId));

/** One contract with its repayment history. Public: any approved account may read any contract. */
export const getLoan = async (db: Db, id: string, now: Date): Promise<LoanDetail | null> => {
  if (!UUID.test(id)) return null;
  const [row] = await joinedSelect(db).where(eq(loans.id, id));
  if (!row) return null;
  const rows = await db.select().from(loanRepayments).where(eq(loanRepayments.loanId, id)).orderBy(asc(loanRepayments.id));
  return { ...toView(row, now), repayments: rows.map((r) => ({ id: r.id, amount: r.amount, at: r.paidAt.toISOString() })) };
};

/** Every contract, newest first (at most `limit`). */
export const listAllLoans = async (db: Db, now: Date, limit: number): Promise<LoanView[]> =>
  (await joinedSelect(db).orderBy(desc(loans.lenderSignedAt), desc(loans.id)).limit(limit)).map((r) => toView(r, now));

/** A player's contracts: the ones they offered ("lent") and the ones offered to them ("borrowed"), newest first. */
export const listMyLoans = async (db: Db, playerId: string, now: Date, limit = 100): Promise<{ lent: LoanView[]; borrowed: LoanView[] }> => {
  const rows = await joinedSelect(db)
    .where(or(eq(loans.lenderId, playerId), eq(loans.borrowerId, playerId)))
    .orderBy(desc(loans.lenderSignedAt), desc(loans.id))
    .limit(limit * 2);
  const views = rows.map((r) => ({ view: toView(r, now), lent: r.loan.lenderId === playerId }));
  return {
    lent: views.filter((v) => v.lent).map((v) => v.view),
    borrowed: views.filter((v) => !v.lent).map((v) => v.view),
  };
};

// ---- Commands ---------------------------------------------------------------------------------

type Failure = {
  ok: false;
  code: 400 | 403 | 404 | 409;
  error: string;
};
const fail = (code: Failure["code"], error: string): Failure => ({ ok: false, code, error });

type Outcome<T> = { ok: true; value: T } | Failure;

/** Core action errors to HTTP. */
const actionFailure = (error: { kind: string }): Failure => {
  switch (error.kind) {
    case "not_borrower":
    case "not_lender":
      return fail(403, error.kind);
    case "not_offered":
    case "exceeds_remaining":
      return fail(409, error.kind);
    // `not_active` is already a web message about freezing accounts, so the loan one is namespaced.
    case "not_active":
      return fail(409, "loan_not_active");
    default:
      return fail(400, error.kind);
  }
};

const lockAccounts = (tx: Tx, ids: string[]): Promise<AccountRow[]> =>
  tx.select().from(accounts).where(inArray(accounts.id, ids)).orderBy(asc(accounts.id)).for("share");

const lockLoan = async (tx: Tx, id: string): Promise<LoanRow | null> => {
  if (!UUID.test(id)) return null;
  const [row] = await tx.select().from(loans).where(eq(loans.id, id)).for("update");
  return row ?? null;
};

const stateOf = (loan: LoanRow, borrowerUsername: string): LoanState => ({
  status: loan.status,
  lenderId: loan.lenderId,
  borrowerId: loan.borrowerId,
  borrowerUsername,
  totalOwed: loan.totalOwed,
  repaid: loan.repaid,
  dueAt: loan.dueAt,
});

/** A Lender offers a Loan contract. Nothing moves yet: the principal is reserved only when the Borrower signs. */
export const offerLoan = (db: Db, lenderId: string, raw: Record<string, unknown>, now: Date): Promise<Outcome<LoanDetail>> =>
  db.transaction(async (tx): Promise<Outcome<LoanDetail>> => {
    const offer = parseLoanOffer(raw, now);
    if (!offer.ok) return fail(400, offer.error.kind);

    const [target] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, offer.value.borrower));
    if (!target) return fail(404, "borrower_not_found");
    if (target.id === lenderId) return fail(400, "cannot_lend_to_self");

    const locked = await lockAccounts(tx, [lenderId, target.id]);
    const lender = locked.find((a) => a.id === lenderId);
    const borrower = locked.find((a) => a.id === target.id);
    if (!lender || !borrower) return fail(404, "borrower_not_found");
    const allowed = checkChipAction(lender);
    if (!allowed.ok) return fail(403, allowed.error.kind);
    if (borrower.role === "admin") return fail(400, "borrower_is_admin");
    if (borrower.status !== "active") return fail(409, "borrower_not_active");

    const season = await currentSeason(tx, { lock: true });
    if (!season) return fail(409, "no_active_season");

    const [row] = await tx
      .insert(loans)
      .values({
        seasonId: season.id,
        lenderId,
        borrowerId: borrower.id,
        principal: offer.value.principal,
        interestPercent: offer.value.interestPercent,
        totalOwed: offer.value.totalOwed,
        dueAt: offer.value.dueAt,
        terms: offer.value.terms,
        lenderSignedAt: now,
      })
      .returning();
    if (!row) throw new Error("loan insert returned no row");

    await recordAuditEvent(tx, {
      kind: "loan.offered",
      actorId: lenderId,
      subjectId: borrower.id,
      seasonId: season.id,
      payload: { loanId: row.id, principal: row.principal, interestPercent: row.interestPercent, totalOwed: row.totalOwed },
    });
    await notify(tx, borrower.id, {
      kind: "loan.offered",
      data: { from: lender.username, loanId: row.id, principal: row.principal, totalOwed: row.totalOwed },
    });
    return { ok: true, value: { ...toView({ loan: row, lender: lender.username, borrower: borrower.username }, now), repayments: [] } };
  });

type Locked = { loan: LoanRow; lender: AccountRow; borrower: AccountRow };

/** Lock the contract, then both parties (loan first, then accounts, then balances: one order everywhere). */
const lockContract = async (tx: Tx, id: string): Promise<Outcome<Locked>> => {
  const loan = await lockLoan(tx, id);
  if (!loan) return fail(404, "not_found");
  const parties = await lockAccounts(tx, [loan.lenderId, loan.borrowerId]);
  const lender = parties.find((a) => a.id === loan.lenderId);
  const borrower = parties.find((a) => a.id === loan.borrowerId);
  if (!lender || !borrower) throw new Error("loan party missing");
  return { ok: true, value: { loan, lender, borrower } };
};

const detailOf = async (tx: Tx, locked: Locked, now: Date): Promise<LoanDetail> => {
  const [fresh] = await tx.select().from(loans).where(eq(loans.id, locked.loan.id));
  const rows = await tx.select().from(loanRepayments).where(eq(loanRepayments.loanId, locked.loan.id)).orderBy(asc(loanRepayments.id));
  return {
    ...toView({ loan: fresh ?? locked.loan, lender: locked.lender.username, borrower: locked.borrower.username }, now),
    repayments: rows.map((r) => ({ id: r.id, amount: r.amount, at: r.paidAt.toISOString() })),
  };
};

/**
 * The Borrower signs by typing their username. In one transaction: the contract row is locked (so a
 * second sign, or a cancel racing this sign, waits and then sees the new status), the principal moves
 * from Lender to Borrower, both signatures stand, and the Lender is told.
 */
export const signContract = (db: Db, id: string, actorId: string, typed: unknown, now: Date): Promise<Outcome<LoanDetail>> =>
  db.transaction(async (tx): Promise<Outcome<LoanDetail>> => {
    const got = await lockContract(tx, id);
    if (!got.ok) return got;
    const { loan, lender, borrower } = got.value;

    const signed = signLoan(stateOf(loan, borrower.username), { actorId, typed, now });
    if (!signed.ok) return actionFailure(signed.error);
    const allowed = checkChipAction(borrower);
    if (!allowed.ok) return fail(403, allowed.error.kind);
    if (lender.status !== "active") return fail(409, "lender_not_active");

    const season = await currentSeason(tx, { lock: true });
    if (!season || season.id !== loan.seasonId) return fail(409, "no_active_season");

    const posted = await postTransaction(tx, {
      kind: "loan_disbursement",
      actorId: borrower.id,
      entries: move({ kind: "player", id: lender.id }, { kind: "player", id: borrower.id }, loan.principal),
    });
    if (!posted.ok) {
      switch (posted.error.kind) {
        case "would_go_negative":
          return fail(409, "lender_insufficient_balance");
        case "no_active_season":
          return fail(409, "no_active_season");
        default:
          throw new Error(`unexpected ledger error: ${posted.error.kind}`);
      }
    }

    await tx
      .update(loans)
      .set({ status: "active", borrowerSignedAt: signed.value.borrowerSignedAt, disbursementTransactionId: posted.value.id })
      .where(eq(loans.id, loan.id));
    await recordAuditEvent(tx, {
      kind: "loan.signed",
      actorId: borrower.id,
      subjectId: lender.id,
      seasonId: loan.seasonId,
      payload: { loanId: loan.id, principal: loan.principal, totalOwed: loan.totalOwed, transactionId: posted.value.id },
    });
    await notify(tx, lender.id, {
      kind: "loan.signed",
      data: { from: borrower.username, loanId: loan.id, principal: loan.principal },
    });
    return { ok: true, value: await detailOf(tx, got.value, now) };
  });

/** The Borrower declines (`decline`) or the Lender withdraws (`cancel`) an offer that is still unsigned. */
export const closeOffer = (
  db: Db,
  id: string,
  actorId: string,
  how: "decline" | "cancel",
  now: Date,
): Promise<Outcome<LoanDetail>> =>
  db.transaction(async (tx): Promise<Outcome<LoanDetail>> => {
    const got = await lockContract(tx, id);
    if (!got.ok) return got;
    const { loan, lender, borrower } = got.value;

    const state = stateOf(loan, borrower.username);
    const planned = how === "decline" ? declineLoan(state, actorId) : cancelLoan(state, actorId);
    if (!planned.ok) return actionFailure(planned.error);
    if (how === "decline") {
      const allowed = checkChipAction(borrower);
      if (!allowed.ok) return fail(403, allowed.error.kind);
    } else {
      const allowed = checkChipAction(lender);
      if (!allowed.ok) return fail(403, allowed.error.kind);
    }

    await tx.update(loans).set({ status: planned.value.status, closedAt: now }).where(eq(loans.id, loan.id));
    const actor = how === "decline" ? borrower : lender;
    const other = how === "decline" ? lender : borrower;
    await recordAuditEvent(tx, {
      kind: how === "decline" ? "loan.declined" : "loan.cancelled",
      actorId: actor.id,
      subjectId: other.id,
      seasonId: loan.seasonId,
      payload: { loanId: loan.id, principal: loan.principal },
    });
    await notify(tx, other.id, {
      kind: how === "decline" ? "loan.declined" : "loan.cancelled",
      data: { from: actor.username, loanId: loan.id },
    });
    return { ok: true, value: await detailOf(tx, got.value, now) };
  });

export type RepaymentResult = { loan: LoanDetail; amount: number; balance: number; completed: boolean };

/** The Borrower pays back part or all of what remains. The payment that clears the loan makes it `repaid`. */
export const repayLoan = (db: Db, id: string, actorId: string, rawAmount: unknown, now: Date): Promise<Outcome<RepaymentResult>> =>
  db.transaction(async (tx): Promise<Outcome<RepaymentResult>> => {
    const got = await lockContract(tx, id);
    if (!got.ok) return got;
    const { loan, lender, borrower } = got.value;

    const plan = planRepayment(stateOf(loan, borrower.username), actorId, rawAmount);
    if (!plan.ok) return actionFailure(plan.error);
    // Re-checked on the locked row: a freeze that already committed stops the payment.
    const allowed = checkChipAction(borrower);
    if (!allowed.ok) return fail(403, allowed.error.kind);

    const posted = await postTransaction(tx, {
      kind: "loan_repayment",
      actorId: borrower.id,
      entries: move({ kind: "player", id: borrower.id }, { kind: "player", id: lender.id }, plan.value.amount),
    });
    if (!posted.ok) {
      switch (posted.error.kind) {
        case "would_go_negative":
          return fail(409, "insufficient_balance");
        case "no_active_season":
          return fail(409, "no_active_season");
        default:
          throw new Error(`unexpected ledger error: ${posted.error.kind}`);
      }
    }

    await tx.insert(loanRepayments).values({ loanId: loan.id, amount: plan.value.amount, transactionId: posted.value.id, paidAt: now });
    await tx
      .update(loans)
      .set({ repaid: plan.value.repaid, status: plan.value.status, ...(plan.value.completes ? { closedAt: now } : {}) })
      .where(eq(loans.id, loan.id));

    if (plan.value.completes) {
      await recordAuditEvent(tx, {
        kind: "loan.repaid",
        actorId: borrower.id,
        subjectId: lender.id,
        seasonId: loan.seasonId,
        payload: { loanId: loan.id, totalOwed: loan.totalOwed, transactionId: posted.value.id },
      });
      await notify(tx, lender.id, {
        kind: "loan.repaid",
        data: { from: borrower.username, loanId: loan.id, amount: plan.value.amount },
      });
    } else {
      await notify(tx, lender.id, {
        kind: "loan.repayment",
        data: { from: borrower.username, loanId: loan.id, amount: plan.value.amount, remaining: plan.value.remaining },
      });
    }
    return {
      ok: true,
      value: {
        loan: await detailOf(tx, got.value, now),
        amount: plan.value.amount,
        balance: posted.value.balancesAfter[borrower.id] ?? 0,
        completed: plan.value.completes,
      },
    };
  });

export type SeasonLoanClosure = { cancelled: number; writtenOff: number; writtenOffRemaining: number };

/**
 * FOR THE END-OF-SEASON TICKET (#12). Call it with the caller's `tx`, once, before the season row is marked ended:
 * every `offered` loan of the season becomes `cancelled` and every `active` or overdue loan becomes `written_off`
 * (the unpaid remainder is simply forgiven; the chips are burned by `season_reset` anyway, so no ledger
 * transaction is posted). Each closure writes a `loan.cancelled` / `loan.written_off` Audit event with the
 * admin as actor and notifies both parties. Loans already closed are left alone. Idempotent.
 */
export const closeSeasonLoans = async (tx: Tx, input: { seasonId: string; adminId: string; now: Date }): Promise<SeasonLoanClosure> => {
  const open = await tx
    .select()
    .from(loans)
    .where(and(eq(loans.seasonId, input.seasonId), inArray(loans.status, ["offered", "active"])))
    .orderBy(asc(loans.id))
    .for("update");
  const names = new Map<string, string>();
  const ids = [...new Set(open.flatMap((l) => [l.lenderId, l.borrowerId]))];
  if (ids.length > 0) {
    for (const a of await tx.select({ id: accounts.id, username: accounts.username }).from(accounts).where(inArray(accounts.id, ids))) {
      names.set(a.id, a.username);
    }
  }

  const result: SeasonLoanClosure = { cancelled: 0, writtenOff: 0, writtenOffRemaining: 0 };
  for (const loan of open) {
    const closed = closeLoanAtSeasonEnd(loan);
    if (!closed) continue;
    await tx.update(loans).set({ status: closed.status, closedAt: input.now }).where(eq(loans.id, loan.id));
    const lender = names.get(loan.lenderId) ?? "";
    const borrower = names.get(loan.borrowerId) ?? "";
    if (closed.status === "cancelled") {
      result.cancelled += 1;
      await recordAuditEvent(tx, {
        kind: "loan.cancelled",
        actorId: input.adminId,
        subjectId: loan.borrowerId,
        seasonId: loan.seasonId,
        payload: { loanId: loan.id, principal: loan.principal, because: "season_ended" },
      });
      await notify(tx, loan.borrowerId, { kind: "loan.cancelled", data: { from: lender, loanId: loan.id } });
      await notify(tx, loan.lenderId, { kind: "loan.cancelled", data: { from: borrower, loanId: loan.id } });
    } else {
      const left = remaining(loan);
      result.writtenOff += 1;
      result.writtenOffRemaining += left;
      await recordAuditEvent(tx, {
        kind: "loan.written_off",
        actorId: input.adminId,
        subjectId: loan.borrowerId,
        seasonId: loan.seasonId,
        payload: { loanId: loan.id, principal: loan.principal, totalOwed: loan.totalOwed, repaid: loan.repaid, remaining: left },
      });
      await notify(tx, loan.borrowerId, { kind: "loan.written_off", data: { from: lender, loanId: loan.id, remaining: left } });
      await notify(tx, loan.lenderId, { kind: "loan.written_off", data: { from: borrower, loanId: loan.id, remaining: left } });
    }
  }
  return result;
};

// ---- Routes -----------------------------------------------------------------------------------

/**
 * Loan routes (one `.use` in `createApi`). Guards are the shared bodies from `guards.ts`
 * (macros do not cross plugin boundaries): `member` for reads, `player` for everything that
 * moves chips.
 *   POST /api/loans                 player: offer a contract
 *   GET  /api/loans                 member: every contract, newest first
 *   GET  /api/loans/mine            member: {lent, borrowed}
 *   GET  /api/loans/:id             member: one contract with its repayment history
 *   POST /api/loans/:id/sign        player (the Borrower): {username}
 *   POST /api/loans/:id/decline     player (the Borrower)
 *   POST /api/loans/:id/cancel      player (the Lender)
 *   POST /api/loans/:id/repay       player (the Borrower): {amount}
 * There is no route that edits terms.
 */
export const loanRoutes = (deps: Deps, currentSession: CurrentSession) => {
  const { db, valkey, keys } = deps;
  const now = deps.now ?? systemClock;

  return new Elysia({ name: "loans" })
    .macro({
      member: memberGuard(currentSession),
      player: playerGuard(currentSession),
    })
    .post(
      "/loans",
      async ({ account, body, request, status }) => {
        if (!(await allowWrite(valkey, keys, clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const offered = await offerLoan(db, account.id, body, now());
        return offered.ok ? offered.value : status(offered.code, { error: offered.error });
      },
      {
        player: true,
        body: t.Object({
          borrower: t.String(),
          principal: t.Unknown(),
          interestPercent: t.Optional(t.Unknown()),
          dueAt: t.Optional(t.Unknown()),
          terms: t.Optional(t.Unknown()),
        }),
      },
    )
    .get(
      "/loans",
      async ({ query }) => ({ loans: await listAllLoans(db, now(), Math.min(query.limit ?? 100, 200)) }),
      { member: true, query: t.Object({ limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })) }) },
    )
    .get("/loans/mine", ({ account }) => listMyLoans(db, account.id, now()), { member: true })
    .get(
      "/loans/:id",
      async ({ params, status }) => {
        const loan = await getLoan(db, params.id, now());
        return loan ?? status(404, { error: "not_found" as const });
      },
      { member: true },
    )
    .post(
      "/loans/:id/sign",
      async ({ params, account, body, request, status }) => {
        if (!(await allowWrite(valkey, keys, clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const signed = await signContract(db, params.id, account.id, body.username, now());
        return signed.ok ? signed.value : status(signed.code, { error: signed.error });
      },
      { player: true, body: t.Object({ username: t.String() }) },
    )
    .post(
      "/loans/:id/decline",
      async ({ params, account, request, status }) => {
        if (!(await allowWrite(valkey, keys, clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const closed = await closeOffer(db, params.id, account.id, "decline", now());
        return closed.ok ? closed.value : status(closed.code, { error: closed.error });
      },
      { player: true },
    )
    .post(
      "/loans/:id/cancel",
      async ({ params, account, request, status }) => {
        if (!(await allowWrite(valkey, keys, clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const closed = await closeOffer(db, params.id, account.id, "cancel", now());
        return closed.ok ? closed.value : status(closed.code, { error: closed.error });
      },
      { player: true },
    )
    .post(
      "/loans/:id/repay",
      async ({ params, account, body, request, status }) => {
        if (!(await allowWrite(valkey, keys, clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const repaid = await repayLoan(db, params.id, account.id, body.amount, now());
        return repaid.ok ? repaid.value : status(repaid.code, { error: repaid.error });
      },
      { player: true, body: t.Object({ amount: t.Unknown() }) },
    );
};
