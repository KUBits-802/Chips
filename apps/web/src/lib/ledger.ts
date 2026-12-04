/** Shapes of the ledger API responses (see `apps/api/src/ledger.ts`) and how to word them. */

export type SeasonView = {
  id: string;
  status: "active" | "ended";
  startingBalance: number;
  startedAt: string;
  endedAt: string | null;
};

export type HistoryEntry = {
  id: number;
  transactionId: string;
  kind: string;
  /** Signed: positive chips in, negative chips out. */
  amount: number;
  balanceAfter: number;
  at: string;
  actor: string;
  reason: string | null;
  note: string | null;
  gameTag: string | null;
  counterparties: readonly string[];
};

/** Keep in step with core `TRANSACTION_KINDS`. Unknown kinds fall back to the raw name. */
const kindLabels: Record<string, string> = {
  transfer: "Transfer",
  tip: "Tip",
  game: "Game transfer",
  daily_reward: "Daily reward",
  admin_grant: "Grant",
  admin_removal: "Removal",
  reversal: "Reversal",
  loan_disbursement: "Loan received",
  loan_repayment: "Loan repayment",
  loan_write_off: "Loan written off",
  challenge_entry: "Challenge entry fee",
  challenge_prize: "Challenge prize",
  challenge_refund: "Challenge refund",
  season_reset: "Season ended",
  season_start: "Season started",
};

export const kindLabel = (kind: string): string => kindLabels[kind] ?? kind;

const systemNames: Record<string, string> = { mint: "Mint", burn: "Burn", escrow: "Escrow" };

/** "Transfer from bob", "Season started", "Game transfer to alice". */
export const describeEntry = (e: HistoryEntry): string => {
  const others = e.counterparties.map((c) => systemNames[c] ?? c);
  const person = others[0];
  const label = kindLabel(e.kind);
  if (!person || e.kind === "season_start" || e.kind === "season_reset") return label;
  return `${label} ${e.amount < 0 ? "to" : "from"} ${person}${others.length > 1 ? ` +${others.length - 1}` : ""}`;
};

export const whenBangkok = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });

export const dayBangkok = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Bangkok", dateStyle: "medium" });
