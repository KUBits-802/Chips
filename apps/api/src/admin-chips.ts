import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Elysia, t } from "elysia";
import {
  isTransactionKind,
  planGrant,
  planRemoval,
  planReversal,
  type LedgerError,
  type Result,
  type TransactionCommand,
} from "@chips/core";
import type { Deps } from "./app.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, ledgerBalances, ledgerEntries, ledgerTransactions, type AccountRow } from "./db/schema.ts";
import { postTransaction, type PostError, type PostedTransaction } from "./ledger.ts";
import { currentSeason } from "./seasons.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Failure =
  | { readonly code: 400; readonly error: "invalid_amount" | "reason_required" }
  | { readonly code: 404; readonly error: "not_found" }
  | {
      readonly code: 409;
      readonly error:
        | "would_go_negative"
        | "balance_overflow"
        | "no_active_season"
        | "not_approved"
        | "already_reversed"
        | "season_ended";
    };

/** Domain errors from core and the Ledger -> an HTTP status and error kind. */
type Refusal = PostError | { readonly kind: "already_reversed" } | { readonly kind: "season_ended" };

const failureOf = (error: Refusal): Failure => {
  switch (error.kind) {
    case "invalid_amount":
    case "reason_required":
      return { code: 400, error: error.kind };
    case "would_go_negative":
    case "balance_overflow":
    case "no_active_season":
    case "already_reversed":
    case "season_ended":
      return { code: 409, error: error.kind };
    case "unknown_account":
      return { code: 404, error: "not_found" };
    // Shapes the admin commands never produce: a bug, not a user error.
    case "empty_transaction":
    case "unbalanced":
    case "account_not_allowed":
    case "game_tag_required":
    case "game_tag_not_allowed":
      throw new Error(`admin chip command rejected by the ledger: ${(error satisfies LedgerError).kind}`);
  }
};

type Outcome = { readonly ok: true; readonly value: PostedTransaction } | { readonly ok: false; readonly failure: Failure };

/** A Grant or Removal target must be an approved Player. Admins, system accounts and unknown ids are 404. */
const findTarget = async (db: Db, id: string): Promise<{ account: AccountRow } | { failure: Failure }> => {
  if (!UUID.test(id)) return { failure: { code: 404, error: "not_found" } };
  const [account] = await db.select().from(accounts).where(eq(accounts.id, id));
  if (!account || account.role !== "player") return { failure: { code: 404, error: "not_found" } };
  if (account.status !== "active" && account.status !== "frozen") return { failure: { code: 409, error: "not_approved" } };
  return { account };
};

const postCommand = async (handle: Db | Tx, plan: Result<TransactionCommand, Refusal>): Promise<Outcome> => {
  if (!plan.ok) return { ok: false, failure: failureOf(plan.error) };
  const posted = await postTransaction(handle, plan.value);
  return posted.ok ? posted : { ok: false, failure: failureOf(posted.error) };
};

type TransactionRow = {
  id: string;
  kind: string;
  reason: string | null;
  note: string | null;
  game_tag: string | null;
  reverses_id: string | null;
  reversed_by: string | null;
  season_id: string;
  seq: string | number;
  at: string;
  actor: string;
};

export type TransactionView = {
  readonly id: string;
  readonly kind: string;
  readonly at: string;
  readonly actor: string;
  readonly reason: string | null;
  readonly note: string | null;
  readonly gameTag: string | null;
  /** The Transaction this one undoes (only on a reversal). */
  readonly reverses: string | null;
  /** The Reversal that undid this one, if any. */
  readonly reversedBy: string | null;
  /** True when a Reversal would be allowed now: not reversed yet and from the current Season. */
  readonly reversible: boolean;
  /** Signed. `label` is the username, or `mint` / `burn` / `escrow`. */
  readonly entries: readonly { readonly account: string; readonly label: string; readonly amount: number }[];
};

/**
 * Admin chip control: Grant, Removal, Reversal, plus the reads the admin screens need.
 * `currentSession` is the app's cookie-to-account lookup (macros do not cross plugin boundaries).
 */
export const adminChips = (
  deps: Deps,
  currentSession: (cookie: Record<string, { value?: unknown }>) => Promise<{ account: AccountRow; sessionId: string } | null>,
) => {
  const { db } = deps;

  const listTransactions = async (options: { before?: number; limit: number; player?: string }) => {
    const before = options.before === undefined ? sql`` : sql`and s.seq < ${options.before}`;
    const player = options.player === undefined ? sql`` : sql`and exists (
      select 1 from ledger_entries pe join accounts pa on pa.id::text = pe.account
      where pe.transaction_id = t.id and pa.username = ${options.player})`;
    const rows = (await db.execute(sql`
      select t.id, t.kind, t.reason, t.note, t.game_tag, t.reverses_id, t.season_id, s.seq,
        (select r.id from ledger_transactions r where r.reverses_id = t.id) as reversed_by,
        to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
        a.username as actor
      from ledger_transactions t
      join (select transaction_id, min(id) as seq from ledger_entries group by transaction_id) s on s.transaction_id = t.id
      join accounts a on a.id = t.actor_id
      where true ${before} ${player}
      order by s.seq desc
      limit ${options.limit + 1}
    `)) as unknown as TransactionRow[];

    const page = rows.slice(0, options.limit);
    const ids = page.map((r) => r.id);
    const entryRows =
      ids.length === 0
        ? []
        : await db
            .select({
              transactionId: ledgerEntries.transactionId,
              account: ledgerEntries.account,
              amount: ledgerEntries.amount,
              username: accounts.username,
            })
            .from(ledgerEntries)
            .leftJoin(accounts, sql`${accounts.id}::text = ${ledgerEntries.account}`)
            .where(inArray(ledgerEntries.transactionId, ids))
            .orderBy(asc(ledgerEntries.id));
    const season = await currentSeason(db);

    const transactions = page.map(
      (r): TransactionView => ({
        id: r.id,
        kind: r.kind,
        at: r.at,
        actor: r.actor,
        reason: r.reason,
        note: r.note,
        gameTag: r.game_tag,
        reverses: r.reverses_id,
        reversedBy: r.reversed_by,
        reversible: r.reversed_by === null && season?.id === r.season_id,
        entries: entryRows
          .filter((e) => e.transactionId === r.id)
          .map((e) => ({ account: e.username ?? e.account, label: e.username ?? e.account, amount: e.amount })),
      }),
    );
    return { transactions, nextBefore: rows.length > options.limit ? Number(page.at(-1)!.seq) : null };
  };

  return new Elysia({ name: "admin-chips" })
    .macro({
      admin: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.role !== "admin" || session.account.status !== "active")
            return status(403, { error: "forbidden" as const });
          return session;
        },
      },
    })
    /** Approved Players with their Balance, for the admin pickers. Admins and pending signups are left out. */
    .get(
      "/admin/players",
      async () => {
        const rows = await db
          .select({ id: accounts.id, username: accounts.username, status: accounts.status, balance: ledgerBalances.balance })
          .from(accounts)
          .leftJoin(ledgerBalances, eq(ledgerBalances.account, sql`${accounts.id}::text`))
          .where(and(eq(accounts.role, "player"), inArray(accounts.status, ["active", "frozen"])))
          .orderBy(asc(accounts.username));
        return rows.map((r) => ({ ...r, status: r.status as "active" | "frozen", balance: r.balance ?? 0 }));
      },
      { admin: true },
    )
    /** Every Transaction, newest first, with its Entries and whether it was reversed. Cursor = `nextBefore`. */
    .get(
      "/admin/transactions",
      ({ query }) =>
        listTransactions({
          limit: Math.min(query.limit ?? 30, 100),
          ...(query.before !== undefined ? { before: query.before } : {}),
          ...(query.player ? { player: query.player.trim().toLowerCase() } : {}),
        }),
      {
        admin: true,
        query: t.Object({
          before: t.Optional(t.Numeric({ minimum: 1 })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
          player: t.Optional(t.String()),
        }),
      },
    )
    .post(
      "/admin/chips/grant",
      async ({ body, account, status }) => {
        const target = await findTarget(db, body.playerId);
        if ("failure" in target) return status(target.failure.code, { error: target.failure.error });
        const outcome = await postCommand(
          db,
          planGrant({ adminId: account.id, playerId: target.account.id, amount: body.amount, reason: body.reason }),
        );
        if (!outcome.ok) return status(outcome.failure.code, { error: outcome.failure.error });
        return { transactionId: outcome.value.id, balance: outcome.value.balancesAfter[target.account.id] ?? 0 };
      },
      { admin: true, body: t.Object({ playerId: t.String(), amount: t.Number(), reason: t.String() }) },
    )
    .post(
      "/admin/chips/remove",
      async ({ body, account, status }) => {
        const target = await findTarget(db, body.playerId);
        if ("failure" in target) return status(target.failure.code, { error: target.failure.error });
        const outcome = await postCommand(
          db,
          planRemoval({ adminId: account.id, playerId: target.account.id, amount: body.amount, reason: body.reason }),
        );
        if (!outcome.ok) return status(outcome.failure.code, { error: outcome.failure.error });
        return { transactionId: outcome.value.id, balance: outcome.value.balancesAfter[target.account.id] ?? 0 };
      },
      { admin: true, body: t.Object({ playerId: t.String(), amount: t.Number(), reason: t.String() }) },
    )
    .post(
      "/admin/transactions/:id/reverse",
      async ({ params, body, account, status }) => {
        if (!UUID.test(params.id)) return status(404, { error: "not_found" as const });
        const outcome = await db.transaction(async (tx): Promise<Outcome> => {
          // The row lock makes two racing reversals of one Transaction take turns; the unique index on reverses_id is the backstop.
          const [original] = await tx.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, params.id)).for("update");
          if (!original || !isTransactionKind(original.kind)) return { ok: false, failure: { code: 404, error: "not_found" } };

          const season = await currentSeason(tx);
          if (!season) return { ok: false, failure: failureOf({ kind: "no_active_season" }) };
          // Reversing an earlier Season's Transaction would change this Season's Balances for chips that were already reset.
          if (original.seasonId !== season.id) return { ok: false, failure: failureOf({ kind: "season_ended" }) };

          const [existing] = await tx
            .select({ id: ledgerTransactions.id })
            .from(ledgerTransactions)
            .where(eq(ledgerTransactions.reversesId, original.id));
          const stored = await tx
            .select({ account: ledgerEntries.account, amount: ledgerEntries.amount })
            .from(ledgerEntries)
            .where(eq(ledgerEntries.transactionId, original.id))
            .orderBy(asc(ledgerEntries.id));

          const plan = planReversal({
            original: { id: original.id, kind: original.kind, entries: stored },
            alreadyReversed: existing !== undefined,
            adminId: account.id,
            reason: body.reason,
          });
          return postCommand(tx, plan);
        });
        if (!outcome.ok) return status(outcome.failure.code, { error: outcome.failure.error });
        return { transactionId: outcome.value.id };
      },
      { admin: true, body: t.Object({ reason: t.String() }) },
    );
};
