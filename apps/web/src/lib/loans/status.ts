import type { LoanView } from "@chips/api";
import { dayBangkok } from "#lib/ledger.ts";

export type { LoanDetail, LoanView, RepaymentView } from "@chips/api";

/** The seven states a person can see. `overdue` is derived by the server from the due date and the clock. */
const labels: Record<LoanView["displayStatus"], string> = {
  offered: "Offered",
  active: "Active",
  repaid: "Repaid",
  overdue: "Overdue",
  written_off: "Written off",
  declined: "Declined",
  cancelled: "Cancelled",
};

export const statusLabel = (status: LoanView["displayStatus"]): string => labels[status];

/** "Due 12 Mar 2026", or "No due date". Due dates are Bangkok calendar days. */
export const dueText = (loan: Pick<LoanView, "dueAt">): string =>
  loan.dueAt ? `Due ${dayBangkok(loan.dueAt)}` : "No due date";

/** The date input gives `YYYY-MM-DD`: the loan is due at the end of that Bangkok day. */
export const endOfBangkokDay = (date: string): string => `${date}T23:59:59.999+07:00`;

/** What the signed-in player is to this contract. */
export const roleIn = (loan: Pick<LoanView, "lender" | "borrower">, me: string | undefined): "lender" | "borrower" | "bystander" =>
  loan.lender === me ? "lender" : loan.borrower === me ? "borrower" : "bystander";

/** A one-line sentence for a list row, from the viewer's side. The badge says how it ended. */
export const headline = (loan: LoanView, me: string | undefined): string => {
  const role = roleIn(loan, me);
  const verb = ["offered", "declined", "cancelled"].includes(loan.status) ? "offered" : "lent";
  if (role === "lender") return `You ${verb} ${loan.borrower}`;
  if (role === "borrower") return `${loan.lender} ${verb} you`;
  return `${loan.lender} ${verb} ${loan.borrower}`;
};
