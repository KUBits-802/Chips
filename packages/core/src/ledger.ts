import { err, ok, type Result } from "./result.ts";

/**
 * The Ledger rules. Pure: a command plus the current balances in, balanced Entries
 * or a domain error value out. Nothing here touches the database.
 *
 * Amounts are integer Chips held as JS numbers (stored as bigint in Postgres).
 * Every amount is checked to be a safe integer no larger than `MAX_AMOUNT`, and
 * every resulting balance to be a safe integer, so arithmetic never loses precision.
 */

export const MAX_AMOUNT = 1_000_000_000_000;

export type SystemAccountKind = "mint" | "burn" | "escrow";
export type LedgerAccount = { readonly kind: "player"; readonly id: string } | { readonly kind: SystemAccountKind };

/** The stable string for an account: the player's id, or `mint` / `burn` / `escrow`. Used as the balance row key. */
export type AccountKey = string;

const SYSTEM_KINDS: readonly SystemAccountKind[] = ["mint", "burn", "escrow"];
const isSystemKind = (key: string): key is SystemAccountKind => (SYSTEM_KINDS as readonly string[]).includes(key);

export const accountKey = (account: LedgerAccount): AccountKey => (account.kind === "player" ? account.id : account.kind);

export const accountFromKey = (key: AccountKey): LedgerAccount =>
  isSystemKind(key) ? { kind: key } : { kind: "player", id: key };

/** Mint (new chips come from it) and Burn (removed chips go to it) may go negative or positive. Players and Escrow may not go below 0. */
export const canGoNegative = (account: LedgerAccount): boolean => account.kind === "mint" || account.kind === "burn";

/** One account's side of a Transaction. Positive: chips in. Negative: chips out. */
export type Entry = { readonly account: LedgerAccount; readonly amount: number };

/** `amount` chips leave `from` and arrive in `to`: two entries that always balance. */
export const move = (from: LedgerAccount, to: LedgerAccount, amount: number): readonly Entry[] => [
  { account: from, amount: -amount },
  { account: to, amount },
];

/** Account keys of every entry, sorted and de-duplicated: the one order in which rows are locked, so concurrent Transactions cannot deadlock. */
export const lockOrder = (entries: readonly Entry[]): AccountKey[] =>
  [...new Set(entries.map((e) => accountKey(e.account)))].sort();

export type InvalidAmount = { readonly kind: "invalid_amount" };

/** A positive integer number of Chips, at most `MAX_AMOUNT`. Use at every boundary that receives an amount. */
export const parseAmount = (raw: unknown): Result<number, InvalidAmount> =>
  typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 && raw <= MAX_AMOUNT
    ? ok(raw)
    : err({ kind: "invalid_amount" });

/** What a kind of Transaction may do. To add a kind, add a line here; everything else follows from the types. */
type KindRule = {
  /** Admin actions need a non-empty Reason. */
  readonly reason: "required" | "optional";
  /** The System accounts this kind may touch. Players are always allowed. */
  readonly systemAccounts: readonly SystemAccountKind[];
  /** The Audit event recorded with every Transaction of this kind (`<domain>.<past_tense_action>`). */
  readonly audit: `chips.${string}`;
  /** A Game transfer must carry a Game tag; no other kind may. */
  readonly gameTag?: "required";
};

export const TRANSACTION_KINDS = {
  transfer: { reason: "optional", systemAccounts: [], audit: "chips.transferred" },
  tip: { reason: "optional", systemAccounts: [], audit: "chips.tipped" },
  game: { reason: "optional", systemAccounts: [], audit: "chips.game_settled", gameTag: "required" },
  daily_reward: { reason: "optional", systemAccounts: ["mint"], audit: "chips.daily_reward_claimed" },
  admin_grant: { reason: "required", systemAccounts: ["mint"], audit: "chips.granted" },
  admin_removal: { reason: "required", systemAccounts: ["burn"], audit: "chips.removed" },
  reversal: { reason: "required", systemAccounts: ["mint", "burn", "escrow"], audit: "chips.reversed" },
  loan_disbursement: { reason: "optional", systemAccounts: [], audit: "chips.loan_disbursed" },
  loan_repayment: { reason: "optional", systemAccounts: [], audit: "chips.loan_repaid" },
  loan_write_off: { reason: "optional", systemAccounts: [], audit: "chips.loan_written_off" },
  challenge_entry: { reason: "optional", systemAccounts: ["escrow"], audit: "chips.challenge_entered" },
  challenge_prize: { reason: "optional", systemAccounts: ["mint", "escrow"], audit: "chips.challenge_prize_paid" },
  challenge_refund: { reason: "optional", systemAccounts: ["escrow"], audit: "chips.challenge_refunded" },
  season_reset: { reason: "required", systemAccounts: ["burn"], audit: "chips.season_reset" },
  season_start: { reason: "required", systemAccounts: ["mint"], audit: "chips.season_started" },
} as const satisfies Record<string, KindRule>;

export type TransactionKind = keyof typeof TRANSACTION_KINDS;
export const isTransactionKind = (value: string): value is TransactionKind => Object.hasOwn(TRANSACTION_KINDS, value);

/** The Audit event kinds the Ledger writes; the audit module adds them to `AUDIT_KINDS`. */
export const LEDGER_AUDIT_KINDS = Object.values(TRANSACTION_KINDS).map((rule) => rule.audit);

/** Game tags are normalized by the caller (ticket: game transfers); the Ledger stores both forms. */
export type GameTag = { readonly label: string; readonly key: string };

export type TransactionCommand = {
  readonly kind: TransactionKind;
  /** The account that did it (Player or Admin). */
  readonly actorId: string;
  readonly entries: readonly Entry[];
  readonly reason?: string;
  readonly note?: string;
  readonly gameTag?: GameTag;
  /** Only for a `reversal`: the id of the Transaction it undoes. */
  readonly reverses?: string;
};

/** Current balances by account key. An account that is missing holds 0. */
export type Balances = ReadonlyMap<AccountKey, number>;

export type LedgerError =
  | { readonly kind: "empty_transaction" }
  | InvalidAmount
  | { readonly kind: "unbalanced"; readonly sum: number }
  | { readonly kind: "account_not_allowed"; readonly account: AccountKey }
  | { readonly kind: "reason_required" }
  | { readonly kind: "game_tag_required" }
  | { readonly kind: "game_tag_not_allowed" }
  | { readonly kind: "balance_overflow"; readonly account: AccountKey }
  | {
      readonly kind: "would_go_negative";
      readonly account: AccountKey;
      readonly balance: number;
      readonly change: number;
    };

/** A Transaction that passed every rule: ready to persist. */
export type BalancedTransaction = {
  readonly kind: TransactionKind;
  readonly actorId: string;
  readonly entries: readonly Entry[];
  readonly reason: string | null;
  readonly note: string | null;
  readonly gameTag: GameTag | null;
  readonly reverses: string | null;
  /** The balance of every touched account once the entries apply. */
  readonly balancesAfter: Balances;
};

const trimmedOrNull = (text: string | undefined): string | null => {
  const trimmed = text?.trim();
  return trimmed ? trimmed : null;
};

/**
 * Check a command against the current balances. Errors come back as values,
 * never thrown. Order of checks: shape, balance, kind rules, then no-negative.
 */
export const buildTransaction = (
  command: TransactionCommand,
  balances: Balances,
): Result<BalancedTransaction, LedgerError> => {
  const { entries } = command;
  if (entries.length === 0) return err({ kind: "empty_transaction" });

  let sum = 0;
  for (const { amount } of entries) {
    if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > MAX_AMOUNT) return err({ kind: "invalid_amount" });
    sum += amount;
  }
  if (sum !== 0) return err({ kind: "unbalanced", sum });

  const rule: KindRule = TRANSACTION_KINDS[command.kind];
  for (const { account } of entries) {
    if (account.kind !== "player" && !rule.systemAccounts.includes(account.kind)) {
      return err({ kind: "account_not_allowed", account: account.kind });
    }
  }

  const reason = trimmedOrNull(command.reason);
  if (rule.reason === "required" && reason === null) return err({ kind: "reason_required" });

  if (rule.gameTag === "required" && !command.gameTag) return err({ kind: "game_tag_required" });
  if (rule.gameTag !== "required" && command.gameTag) return err({ kind: "game_tag_not_allowed" });

  const change = new Map<AccountKey, number>();
  const accounts = new Map<AccountKey, LedgerAccount>();
  for (const { account, amount } of entries) {
    const key = accountKey(account);
    accounts.set(key, account);
    change.set(key, (change.get(key) ?? 0) + amount);
  }

  const balancesAfter = new Map<AccountKey, number>();
  for (const key of lockOrder(entries)) {
    const delta = change.get(key) ?? 0;
    const balance = balances.get(key) ?? 0;
    const after = balance + delta;
    if (!Number.isSafeInteger(after)) return err({ kind: "balance_overflow", account: key });
    if (after < 0 && !canGoNegative(accounts.get(key)!)) {
      return err({ kind: "would_go_negative", account: key, balance, change: delta });
    }
    balancesAfter.set(key, after);
  }

  return ok({
    kind: command.kind,
    actorId: command.actorId,
    entries,
    reason,
    note: trimmedOrNull(command.note),
    gameTag: command.gameTag ?? null,
    reverses: command.reverses ?? null,
    balancesAfter,
  });
};
