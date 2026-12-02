import { describe, expect, test } from "bun:test";
import {
  cancelLoan,
  closeLoanAtSeasonEnd,
  declineLoan,
  displayStatus,
  interestAmount,
  isOverdue,
  parseLoanOffer,
  planRepayment,
  remaining,
  signLoan,
  totalOwed,
  type LoanState,
} from "../src/index.ts";

const NOW = new Date("2026-03-10T12:00:00Z");
const at = (iso: string) => new Date(iso);

const loan = (over: Partial<LoanState> = {}): LoanState => ({
  status: "offered",
  lenderId: "lender-id",
  borrowerId: "borrower-id",
  borrowerUsername: "bob",
  totalOwed: 110,
  repaid: 0,
  dueAt: null,
  ...over,
});

describe("total owed", () => {
  test("is principal times (1 + interest), whole chips", () => {
    expect(totalOwed(100, 0)).toBe(100);
    expect(totalOwed(100, 10)).toBe(110);
    expect(totalOwed(1000, 50)).toBe(1500);
  });
  test("rounds the interest UP to a whole chip", () => {
    expect(interestAmount(1, 1)).toBe(1); // 0.01 -> 1
    expect(interestAmount(33, 10)).toBe(4); // 3.3 -> 4
    expect(interestAmount(10, 5)).toBe(1); // 0.5 -> 1
    expect(interestAmount(50, 10)).toBe(5); // exact, no extra chip
    expect(totalOwed(33, 10)).toBe(37);
  });
  test("zero interest never adds a chip, whatever the principal", () => {
    expect(totalOwed(7, 0)).toBe(7);
  });
  test("stays exact at the largest principal", () => {
    expect(totalOwed(1e12, 50)).toBe(1.5e12);
    expect(interestAmount(999_999_999_999, 33)).toBe(330_000_000_000); // 329,999,999,999.67 rounded up
    expect(totalOwed(999_999_999_999, 33)).toBe(1_329_999_999_999);
  });
});

describe("remaining and overdue", () => {
  test("remaining after partial payments", () => {
    expect(remaining(loan({ repaid: 0 }))).toBe(110);
    expect(remaining(loan({ repaid: 40 }))).toBe(70);
    expect(remaining(loan({ repaid: 110 }))).toBe(0);
  });
  test("overdue only when active, past due and something remains", () => {
    const active = loan({ status: "active", dueAt: at("2026-03-10T11:59:59Z"), repaid: 10 });
    expect(isOverdue(active, NOW)).toBe(true);
    expect(displayStatus(active, NOW)).toBe("overdue");
  });
  test("the due instant itself is not overdue yet", () => {
    expect(isOverdue(loan({ status: "active", dueAt: NOW }), NOW)).toBe(false);
  });
  test("no due date is never overdue", () => {
    expect(isOverdue(loan({ status: "active", dueAt: null }), NOW)).toBe(false);
  });
  test("nothing remaining is not overdue", () => {
    expect(isOverdue(loan({ status: "active", dueAt: at("2026-01-01T00:00:00Z"), repaid: 110 }), NOW)).toBe(false);
  });
  test("only active loans can be overdue", () => {
    for (const status of ["offered", "repaid", "declined", "cancelled", "written_off"] as const) {
      expect(displayStatus(loan({ status, dueAt: at("2026-01-01T00:00:00Z") }), NOW)).toBe(status);
    }
  });
  test("overdue follows the clock, nothing is stored", () => {
    const l = loan({ status: "active", dueAt: at("2026-03-11T00:00:00Z") });
    expect(displayStatus(l, NOW)).toBe("active");
    expect(displayStatus(l, at("2026-03-11T00:00:01Z"))).toBe("overdue");
  });
});

describe("parseLoanOffer", () => {
  const raw = { borrower: " Bob ", principal: 100, interestPercent: 10, terms: "  pay me back  " };
  test("accepts and normalizes", () => {
    const parsed = parseLoanOffer(raw, NOW);
    expect(parsed).toEqual({
      ok: true,
      value: { borrower: "bob", principal: 100, interestPercent: 10, totalOwed: 110, dueAt: null, terms: "pay me back" },
    });
  });
  test("interest and terms are optional", () => {
    const parsed = parseLoanOffer({ borrower: "bob", principal: 5 }, NOW);
    expect(parsed.ok && parsed.value).toMatchObject({ interestPercent: 0, totalOwed: 5, terms: "", dueAt: null });
  });
  test("interest must be a whole percent from 0 to 50", () => {
    for (const bad of [-1, 51, 10.5, Number.NaN, "10", null]) {
      expect(parseLoanOffer({ ...raw, interestPercent: bad }, NOW)).toEqual({ ok: false, error: { kind: "invalid_interest" } });
    }
    for (const good of [0, 1, 50]) expect(parseLoanOffer({ ...raw, interestPercent: good }, NOW).ok).toBe(true);
  });
  test("principal must be a positive whole number of chips", () => {
    for (const bad of [0, -5, 1.5, "100", undefined]) {
      expect(parseLoanOffer({ ...raw, principal: bad }, NOW)).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });
  test("a borrower is required", () => {
    expect(parseLoanOffer({ ...raw, borrower: "  " }, NOW)).toEqual({ ok: false, error: { kind: "borrower_required" } });
  });
  test("due date must be a valid date in the future", () => {
    const due = parseLoanOffer({ ...raw, dueAt: "2026-04-01T00:00:00Z" }, NOW);
    expect(due.ok && due.value.dueAt?.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    for (const bad of ["tomorrow", "2026-03-10T12:00:00Z", "2026-01-01T00:00:00Z", 5]) {
      expect(parseLoanOffer({ ...raw, dueAt: bad }, NOW)).toEqual({ ok: false, error: { kind: "invalid_due_date" } });
    }
    expect(parseLoanOffer({ ...raw, dueAt: null }, NOW).ok).toBe(true);
  });
  test("terms are limited to 1000 characters and may be Thai", () => {
    expect(parseLoanOffer({ ...raw, terms: "ก".repeat(1000) }, NOW).ok).toBe(true);
    expect(parseLoanOffer({ ...raw, terms: "x".repeat(1001) }, NOW)).toEqual({ ok: false, error: { kind: "terms_too_long" } });
  });
});

describe("signing", () => {
  const sign = (typed: string, actorId = "borrower-id", l = loan()) => signLoan(l, { actorId, typed, now: NOW });
  test("the borrower typing their exact username activates the loan", () => {
    expect(sign("bob")).toEqual({ ok: true, value: { status: "active", borrowerSignedAt: NOW } });
  });
  test("tolerates surrounding spaces from a phone keyboard, nothing else", () => {
    expect(sign(" bob ").ok).toBe(true);
    for (const wrong of ["Bob", "bo", "bobby", "", "b o b"]) expect(sign(wrong)).toEqual({ ok: false, error: { kind: "signature_mismatch" } });
  });
  test("only the borrower signs", () => {
    expect(sign("bob", "lender-id")).toEqual({ ok: false, error: { kind: "not_borrower" } });
  });
  test("only an offered loan can be signed", () => {
    for (const status of ["active", "repaid", "declined", "cancelled", "written_off"] as const) {
      expect(sign("bob", "borrower-id", loan({ status }))).toEqual({ ok: false, error: { kind: "not_offered" } });
    }
  });
});

describe("declining and cancelling", () => {
  test("the borrower declines an offer", () => {
    expect(declineLoan(loan(), "borrower-id")).toEqual({ ok: true, value: { status: "declined" } });
    expect(declineLoan(loan(), "lender-id")).toEqual({ ok: false, error: { kind: "not_borrower" } });
    expect(declineLoan(loan({ status: "active" }), "borrower-id")).toEqual({ ok: false, error: { kind: "not_offered" } });
  });
  test("the lender cancels before it is signed, never after", () => {
    expect(cancelLoan(loan(), "lender-id")).toEqual({ ok: true, value: { status: "cancelled" } });
    expect(cancelLoan(loan(), "borrower-id")).toEqual({ ok: false, error: { kind: "not_lender" } });
    expect(cancelLoan(loan({ status: "active" }), "lender-id")).toEqual({ ok: false, error: { kind: "not_offered" } });
    expect(cancelLoan(loan({ status: "declined" }), "lender-id")).toEqual({ ok: false, error: { kind: "not_offered" } });
  });
});

describe("repayment", () => {
  const active = (repaid = 0) => loan({ status: "active", repaid });
  test("a partial payment keeps the loan active", () => {
    expect(planRepayment(active(), "borrower-id", 40)).toEqual({
      ok: true,
      value: { amount: 40, repaid: 40, remaining: 70, status: "active", completes: false },
    });
  });
  test("paying exactly what remains repays the loan", () => {
    expect(planRepayment(active(40), "borrower-id", 70)).toEqual({
      ok: true,
      value: { amount: 70, repaid: 110, remaining: 0, status: "repaid", completes: true },
    });
  });
  test("more than remains is refused", () => {
    expect(planRepayment(active(40), "borrower-id", 71)).toEqual({ ok: false, error: { kind: "exceeds_remaining", remaining: 70 } });
  });
  test("amount must be a positive whole number", () => {
    for (const bad of [0, -1, 1.5, "5", null]) {
      expect(planRepayment(active(), "borrower-id", bad)).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });
  test("only the borrower of an active loan repays", () => {
    expect(planRepayment(active(), "lender-id", 5)).toEqual({ ok: false, error: { kind: "not_borrower" } });
    for (const status of ["offered", "repaid", "declined", "cancelled", "written_off"] as const) {
      expect(planRepayment(loan({ status }), "borrower-id", 5)).toEqual({ ok: false, error: { kind: "not_active" } });
    }
  });
  test("an overdue loan can still be repaid", () => {
    expect(planRepayment(loan({ status: "active", dueAt: at("2026-01-01T00:00:00Z") }), "borrower-id", 10).ok).toBe(true);
  });
});

describe("season end", () => {
  test("offered loans are cancelled, active and overdue loans are written off, closed loans stay", () => {
    expect(closeLoanAtSeasonEnd(loan())).toEqual({ status: "cancelled" });
    expect(closeLoanAtSeasonEnd(loan({ status: "active" }))).toEqual({ status: "written_off" });
    expect(closeLoanAtSeasonEnd(loan({ status: "active", dueAt: at("2026-01-01T00:00:00Z") }))).toEqual({ status: "written_off" });
    for (const status of ["repaid", "declined", "cancelled", "written_off"] as const) {
      expect(closeLoanAtSeasonEnd(loan({ status }))).toBeNull();
    }
  });
});
