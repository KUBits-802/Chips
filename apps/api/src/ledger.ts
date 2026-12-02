import { and, eq, inArray, sql } from "drizzle-orm";
import {
  accountFromKey,
  accountKey,
  buildTransaction,
  err,
  lockOrder,
  ok,
  TRANSACTION_KINDS,
  type AccountKey,
  type LedgerError,
  type Result,
  type TransactionCommand,
} from "@chips/core";
import { recordAuditEvent } from "./audit.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, ledgerBalances, ledgerEntries, ledgerTransactions } from "./db/schema.ts";
import { publishBalance } from "./live.ts";
import { currentSeason } from "./seasons.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PostError =
  | LedgerError
  /** An entry names a player that does not exist, or an Admin (Admins hold no Balance). */
  | { readonly kind: "unknown_account"; readonly account: AccountKey }
  /** Chips only move during a Season. */
  | { readonly kind: "no_active_season" };

export type PostedTransaction = {
  readonly id: string;
  readonly seasonId: string;
  /** The balance of every touched account after the Transaction. */
  readonly balancesAfter: Readonly<Record<AccountKey, number>>;
};

/**
 * Post a Ledger Transaction. THE way chips move: every later ticket calls this and nothing else.
 *
 * Pass a `Db` for a stand-alone Transaction, or the `Tx` of a larger database transaction
 * (it becomes a savepoint) when the caller must change other rows atomically with the chips,
 * for example a loan status next to the loan's disbursement.
 *
 * Inside one database transaction it
 *   1. checks the accounts exist (players only, never admins) and finds the current Season;
 *   2. locks the balance rows in sorted key order (the same order everywhere, so no deadlocks);
 *   3. runs core `buildTransaction` against the locked balances (balanced, no negative, kind rules);
 *   4. inserts the Transaction and its Entries, updates the cached balances, records the Audit event.
 * A domain error returns `{ok:false}` and writes nothing; unexpected failures throw and roll back.
 */
export const postTransaction = (
  handle: Db | Tx,
  command: TransactionCommand,
): Promise<Result<PostedTransaction, PostError>> =>
  handle.transaction(async (tx): Promise<Result<PostedTransaction, PostError>> => {
    const keys = lockOrder(command.entries);

    const playerKeys = keys.filter((key) => accountFromKey(key).kind === "player");
    const validPlayers = playerKeys.filter((key) => UUID.test(key));
    const found =
      validPlayers.length === 0
        ? []
        : await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(and(inArray(accounts.id, validPlayers), eq(accounts.role, "player")));
    const known = new Set(found.map((row) => row.id));
    const unknown = playerKeys.find((key) => !known.has(key));
    if (unknown !== undefined) return err({ kind: "unknown_account", account: unknown });

    // Share-lock the Season so ending it waits for chips in flight.
    const season = await currentSeason(tx, { lock: true });
    if (!season) return err({ kind: "no_active_season" });

    const balances = new Map<AccountKey, number>();
    for (const key of keys) {
      if (known.has(key)) {
        await tx.insert(ledgerBalances).values({ account: key, playerId: key }).onConflictDoNothing();
      }
      const [row] = await tx.select().from(ledgerBalances).where(eq(ledgerBalances.account, key)).for("update");
      if (!row) throw new Error(`ledger account ${key} has no balance row`);
      balances.set(key, row.balance);
    }

    const built = buildTransaction(command, balances);
    if (!built.ok) return built;
    const t = built.value;

    const [created] = await tx
      .insert(ledgerTransactions)
      .values({
        kind: t.kind,
        actorId: t.actorId,
        reason: t.reason,
        note: t.note,
        gameTag: t.gameTag?.label ?? null,
        gameTagKey: t.gameTag?.key ?? null,
        reversesId: t.reverses,
        seasonId: season.id,
      })
      .returning({ id: ledgerTransactions.id });
    if (!created) throw new Error("ledger transaction insert returned no row");

    await tx
      .insert(ledgerEntries)
      .values(t.entries.map((e) => ({ transactionId: created.id, account: accountKey(e.account), amount: e.amount })));

    for (const key of keys) {
      await tx
        .update(ledgerBalances)
        .set({ balance: t.balancesAfter.get(key) ?? 0 })
        .where(eq(ledgerBalances.account, key));
    }

    // The player on the receiving side (else any player but the actor) is the event's subject, so the Audit log's player filter finds them.
    const players = t.entries.flatMap((e) => (e.account.kind === "player" ? [{ id: e.account.id, amount: e.amount }] : []));
    const subject = players.find((p) => p.amount > 0 && p.id !== t.actorId) ?? players.find((p) => p.id !== t.actorId);

    await recordAuditEvent(tx, {
      kind: TRANSACTION_KINDS[t.kind].audit,
      actorId: t.actorId,
      ...(subject ? { subjectId: subject.id } : {}),
      ...(t.reason ? { reason: t.reason } : {}),
      seasonId: season.id,
      payload: {
        transactionId: created.id,
        transactionKind: t.kind,
        entries: t.entries.map((e) => ({ account: accountKey(e.account), amount: e.amount })),
        ...(t.note ? { note: t.note } : {}),
        ...(t.gameTag ? { gameTag: t.gameTag.label } : {}),
        ...(t.reverses ? { reverses: t.reverses } : {}),
      },
    });

    // Every chip movement updates the balances on screen. Pushed only if the outermost transaction commits.
    for (const p of players) await publishBalance(tx, p.id, t.balancesAfter.get(p.id) ?? 0);

    return ok({ id: created.id, seasonId: season.id, balancesAfter: Object.fromEntries(t.balancesAfter) });
  });

/** A Player's cached Balance (0 before their first Entry). */
export const getBalance = async (db: Db | Tx, playerId: string): Promise<number> => {
  const [row] = await db.select({ balance: ledgerBalances.balance }).from(ledgerBalances).where(eq(ledgerBalances.account, playerId));
  return row?.balance ?? 0;
};

export type HistoryEntry = {
  readonly id: number;
  readonly transactionId: string;
  readonly kind: string;
  /** Signed: positive chips in, negative chips out. */
  readonly amount: number;
  /** The Player's Balance right after this Entry. */
  readonly balanceAfter: number;
  readonly at: string;
  readonly actor: string;
  readonly reason: string | null;
  readonly note: string | null;
  readonly gameTag: string | null;
  /** The other accounts in the Transaction: usernames, or `mint` / `burn` / `escrow`. */
  readonly counterparties: readonly string[];
};

type HistoryRow = {
  id: string | number;
  transaction_id: string;
  amount: string | number;
  balance_after: string | number;
  kind: string;
  at: string;
  actor: string;
  reason: string | null;
  note: string | null;
  game_tag: string | null;
};

/** Every Entry on a Player's account, newest first, with the running Balance. Cursor = entry id. */
export const listHistory = async (
  db: Db,
  playerId: string,
  options: { before?: number; limit: number },
): Promise<{ entries: HistoryEntry[]; nextBefore: number | null }> => {
  const before = options.before === undefined ? sql`` : sql`where h.id < ${options.before}`;
  const rows = (await db.execute(sql`
    select * from (
      select e.id, e.transaction_id, e.amount,
        sum(e.amount) over (order by e.id) as balance_after,
        t.kind, t.reason, t.note, t.game_tag,
        to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
        a.username as actor
      from ledger_entries e
      join ledger_transactions t on t.id = e.transaction_id
      join accounts a on a.id = t.actor_id
      where e.account = ${playerId}
    ) h
    ${before}
    order by h.id desc
    limit ${options.limit + 1}
  `)) as unknown as HistoryRow[];

  const page = rows.slice(0, options.limit);
  const transactionIds = page.map((r) => r.transaction_id);
  const others =
    transactionIds.length === 0
      ? []
      : await db
          .select({ transactionId: ledgerEntries.transactionId, account: ledgerEntries.account, username: accounts.username })
          .from(ledgerEntries)
          .leftJoin(accounts, sql`${accounts.id}::text = ${ledgerEntries.account}`)
          .where(and(inArray(ledgerEntries.transactionId, transactionIds), sql`${ledgerEntries.account} <> ${playerId}`))
          .orderBy(ledgerEntries.id);

  const entries = page.map(
    (r): HistoryEntry => ({
      id: Number(r.id),
      transactionId: r.transaction_id,
      kind: r.kind,
      amount: Number(r.amount),
      balanceAfter: Number(r.balance_after),
      at: r.at,
      actor: r.actor,
      reason: r.reason,
      note: r.note,
      gameTag: r.game_tag,
      counterparties: [
        ...new Set(others.filter((o) => o.transactionId === r.transaction_id).map((o) => o.username ?? o.account)),
      ],
    }),
  );
  return { entries, nextBefore: rows.length > options.limit ? (entries.at(-1)?.id ?? null) : null };
};

/** Accounts whose cached balance differs from the sum of their Entries, plus any Transaction whose Entries do not sum to 0. Empty when the Ledger is sound. */
export const findLedgerDiscrepancies = async (db: Db): Promise<string[]> => {
  const rows = (await db.execute(sql`
    select b.account as problem from ledger_balances b
      left join (select account, sum(amount) as total from ledger_entries group by account) e on e.account = b.account
      where b.balance <> coalesce(e.total, 0)
    union all
    select transaction_id::text as problem from ledger_entries group by transaction_id having sum(amount) <> 0
  `)) as unknown as { problem: string }[];
  return rows.map((r) => r.problem);
};
