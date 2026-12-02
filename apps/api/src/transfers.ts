import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { checkChipAction, move, parseTransferInput, type PlayerTransferKind, type TransferInput } from "@chips/core";
import type { Deps } from "./app.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, type AccountRow } from "./db/schema.ts";
import { postTransaction } from "./ledger.ts";
import { notify, publishFeed } from "./live.ts";

type Session = { account: AccountRow; sessionId: string } | null;
type CurrentSession = (cookie: Record<string, { value?: unknown }>) => Promise<Session>;

type SendError =
  | { code: 400; error: "cannot_send_to_self" | "recipient_is_admin" | "invalid_amount" | "game_tag_required" | "game_tag_not_allowed" }
  | { code: 403; error: "account_frozen" | "not_approved" | "forbidden" }
  | { code: 404; error: "recipient_not_found" }
  | { code: 409; error: "recipient_not_active" | "insufficient_balance" | "no_active_season" };

type Sent = { id: string; kind: PlayerTransferKind; to: string; amount: number; balance: number };

/**
 * One transfer, one database transaction: re-check both accounts under a share lock (a freeze
 * waits for us, and we see a freeze that already committed), then post the Ledger transaction
 * in the same transaction. The Ledger writes the Audit event.
 */
const sendChips = (
  db: Db,
  senderId: string,
  input: TransferInput,
): Promise<SendResult> => db.transaction((tx) => sendChipsIn(tx, senderId, input));

export type SendResult = { ok: true; value: Sent } | ({ ok: false } & SendError);

/**
 * The transfer inside the caller's transaction, so other rows (a payment request share) change
 * atomically with the chips. `quiet` skips the recipient's `transfer.received` notification
 * for callers that send their own.
 */
export const sendChipsIn = async (
  tx: Tx,
  senderId: string,
  input: TransferInput,
  options: { quiet?: boolean } = {},
): Promise<SendResult> => {
    const [recipientRow] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, input.to));
    if (!recipientRow) return { ok: false, code: 404, error: "recipient_not_found" } as const;

    const locked = await tx
      .select()
      .from(accounts)
      .where(inArray(accounts.id, [senderId, recipientRow.id]))
      .orderBy(asc(accounts.id))
      .for("share");
    const sender = locked.find((a) => a.id === senderId);
    const recipient = locked.find((a) => a.id === recipientRow.id);
    if (!sender || !recipient) return { ok: false, code: 404, error: "recipient_not_found" } as const;

    const allowed = checkChipAction(sender);
    if (!allowed.ok) return { ok: false, code: 403, error: allowed.error.kind } as const;
    if (recipient.id === sender.id) return { ok: false, code: 400, error: "cannot_send_to_self" } as const;
    if (recipient.role === "admin") return { ok: false, code: 400, error: "recipient_is_admin" } as const;
    if (recipient.status !== "active") return { ok: false, code: 409, error: "recipient_not_active" } as const;

    const posted = await postTransaction(tx, {
      kind: input.kind,
      actorId: sender.id,
      entries: move({ kind: "player", id: sender.id }, { kind: "player", id: recipient.id }, input.amount),
      ...(input.note ? { note: input.note } : {}),
      ...(input.gameTag ? { gameTag: input.gameTag } : {}),
    });
    if (posted.ok) {
      // Same transaction as the chips: sent after commit, never if this rolls back.
      if (input.kind === "tip") {
        await notify(tx, recipient.id, {
          kind: "tip.received",
          data: { from: sender.username, amount: input.amount, transactionId: posted.value.id, ...(input.note ? { message: input.note } : {}) },
        });
        await publishFeed(tx, {
          kind: "tip",
          from: sender.username,
          to: recipient.username,
          amount: input.amount,
          at: new Date().toISOString(),
          ...(input.note ? { message: input.note } : {}),
        });
      } else if (!options.quiet) {
        await notify(tx, recipient.id, {
          kind: "transfer.received",
          data: {
            from: sender.username,
            amount: input.amount,
            transactionId: posted.value.id,
            ...(input.note ? { note: input.note } : {}),
            ...(input.gameTag ? { gameTag: input.gameTag.label } : {}),
          },
        });
      }
      return {
        ok: true,
        value: {
          id: posted.value.id,
          kind: input.kind,
          to: recipient.username,
          amount: input.amount,
          balance: posted.value.balancesAfter[sender.id] ?? 0,
        },
      } as const;
    }
    switch (posted.error.kind) {
      case "would_go_negative":
        return { ok: false, code: 409, error: "insufficient_balance" } as const;
      case "no_active_season":
        return { ok: false, code: 409, error: "no_active_season" } as const;
      case "unknown_account":
        return { ok: false, code: 404, error: "recipient_not_found" } as const;
      case "invalid_amount":
      case "game_tag_required":
      case "game_tag_not_allowed":
        return { ok: false, code: 400, error: posted.error.kind } as const;
      default:
        // Core already validated the shape; anything else is a bug: roll back and 500.
        throw new Error(`unexpected ledger error: ${posted.error.kind}`);
    }
};

type TipRow = { id: string | number; from_name: string; to_name: string; amount: string | number; note: string | null; at: string };

export type TipView = { id: number; from: string; to: string; amount: number; message: string | null; at: string };

/** The public tip feed: every Tip, newest first. The receiving Entry's id is the cursor. */
export const listTips = async (
  db: Db,
  options: { before?: number; limit: number },
): Promise<{ tips: TipView[]; nextBefore: number | null }> => {
  const before = options.before === undefined ? sql`` : sql`and e.id < ${options.before}`;
  const rows = (await db.execute(sql`
    select e.id, e.amount, t.note,
      to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
      a.username as from_name, r.username as to_name
    from ledger_entries e
    join ledger_transactions t on t.id = e.transaction_id and t.kind = 'tip'
    join accounts a on a.id = t.actor_id
    join accounts r on r.id::text = e.account
    where e.amount > 0 ${before}
    order by e.id desc
    limit ${options.limit + 1}
  `)) as unknown as TipRow[];
  const tips = rows.slice(0, options.limit).map(
    (r): TipView => ({ id: Number(r.id), from: r.from_name, to: r.to_name, amount: Number(r.amount), message: r.note, at: r.at }),
  );
  return { tips, nextBefore: rows.length > options.limit ? (tips.at(-1)?.id ?? null) : null };
};

export type TagSuggestion = { label: string; uses: number };

/**
 * Game tags the group has used, most used first. The label is the first form anyone typed
 * for that case-insensitive key. `prefix` is a normalized key prefix (lower case, collapsed spaces).
 */
export const suggestGameTags = async (db: Db, prefix: string, limit = 20): Promise<TagSuggestion[]> => {
  const rows = (await db.execute(sql`
    select (array_agg(game_tag order by created_at asc))[1] as label, count(*) as uses
    from ledger_transactions
    where game_tag_key is not null and starts_with(game_tag_key, ${prefix})
    group by game_tag_key
    order by count(*) desc, max(created_at) desc
    limit ${limit}
  `)) as unknown as { label: string; uses: string | number }[];
  return rows.map((r) => ({ label: r.label, uses: Number(r.uses) }));
};

/**
 * Transfers, tips and game transfers, the tip feed, and Game tag suggestions.
 * Own guards (macros do not cross plugin boundaries): `member` for reads, `player` for sending.
 */
export const transfers = (deps: Deps, currentSession: CurrentSession) => {
  const { db } = deps;

  return new Elysia({ name: "transfers" })
    .macro({
      member: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.status === "pending") return status(403, { error: "not_approved" as const });
          return session;
        },
      },
      /** Chip actions: active players only. 403 account_frozen | not_approved | forbidden. */
      player: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          const allowed = checkChipAction(session.account);
          if (!allowed.ok) return status(403, { error: allowed.error.kind });
          return session;
        },
      },
    })
    .post(
      "/transfers",
      async ({ account, body, status }) => {
        const input = parseTransferInput(body);
        if (!input.ok) return status(400, { error: input.error.kind });
        if (input.value.to === account.username) return status(400, { error: "cannot_send_to_self" as const });
        const sent = await sendChips(db, account.id, input.value);
        if (sent.ok) return sent.value;
        return status(sent.code, { error: sent.error });
      },
      {
        player: true,
        body: t.Object({
          kind: t.String(),
          to: t.String(),
          amount: t.Unknown(),
          note: t.Optional(t.String()),
          gameTag: t.Optional(t.String()),
        }),
      },
    )
    /** Active players the caller can send to (never themselves). */
    .get(
      "/transfers/recipients",
      async ({ account }) => ({
        players: await db
          .select({ username: accounts.username })
          .from(accounts)
          .where(and(eq(accounts.role, "player"), eq(accounts.status, "active"), ne(accounts.id, account.id)))
          .orderBy(asc(accounts.username)),
      }),
      { member: true },
    )
    .get(
      "/tips",
      ({ query }) =>
        listTips(db, {
          limit: Math.min(query.limit ?? 30, 100),
          ...(query.before !== undefined ? { before: query.before } : {}),
        }),
      {
        member: true,
        query: t.Object({ before: t.Optional(t.Numeric({ minimum: 1 })), limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })) }),
      },
    )
    .get(
      "/game-tags",
      async ({ query }) => ({
        tags: await suggestGameTags(db, (query.q ?? "").normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase()),
      }),
      { member: true, query: t.Object({ q: t.Optional(t.String()) }) },
    );
};
