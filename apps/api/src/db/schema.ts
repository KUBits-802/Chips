import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Stored normalized (trimmed, lowercase) via core `normalizeUsername`. */
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["player", "admin"] }).notNull(),
  status: text("status", { enum: ["pending", "active", "rejected", "frozen"] }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AccountRow = typeof accounts.$inferSelect;

/** A competition period. A partial unique index allows at most one `active` row. */
export const seasons = pgTable(
  "seasons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    status: text("status", { enum: ["active", "ended"] }).notNull().default("active"),
    /** Integer Chips. Postgres bigint; a JS number is safe because core caps every amount. */
    startingBalance: bigint("starting_balance", { mode: "number" }).notNull(),
    startedBy: uuid("started_by").notNull().references(() => accounts.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("seasons_one_active").on(t.status).where(sql`${t.status} = 'active'`)],
);

export type SeasonRow = typeof seasons.$inferSelect;

/**
 * Final standings: one row per Player, written once when a Season ends (append-only; a trigger in the
 * migration rejects UPDATE, DELETE and TRUNCATE). `username` is copied so the archive reads the same forever.
 */
export const seasonStandings = pgTable(
  "season_standings",
  {
    seasonId: uuid("season_id").notNull().references(() => seasons.id),
    playerId: uuid("player_id").notNull().references(() => accounts.id),
    username: text("username").notNull(),
    rank: integer("rank").notNull(),
    finalBalance: bigint("final_balance", { mode: "number" }).notNull(),
  },
  (t) => [
    unique("season_standings_one_per_player").on(t.seasonId, t.playerId),
    index("season_standings_rank_idx").on(t.seasonId, t.rank),
    check("season_standings_balance_non_negative", sql`${t.finalBalance} >= 0`),
  ],
);

/**
 * Append-only: a database trigger (see the migration) rejects UPDATE, DELETE and TRUNCATE.
 * Write only through `recordAuditEvent` in `audit.ts`.
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** One of core `AUDIT_KINDS`. */
    kind: text("kind").notNull(),
    /** Who did it. */
    actorId: uuid("actor_id").references(() => accounts.id),
    /** The player the action is about, when it differs from the actor. */
    subjectId: uuid("subject_id").references(() => accounts.id),
    /** An Admin action's Reason. */
    reason: text("reason"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    /** Which Season it happened in. */
    seasonId: uuid("season_id").references(() => seasons.id),
  },
  (t) => [
    index("audit_events_kind_idx").on(t.kind),
    index("audit_events_actor_idx").on(t.actorId),
    index("audit_events_subject_idx").on(t.subjectId),
    index("audit_events_season_idx").on(t.seasonId),
  ],
);

export type AuditEventRow = typeof auditEvents.$inferSelect;

/**
 * The cached Balance of every ledger account: one row per Player (key = account id)
 * plus the System accounts `mint`, `burn`, `escrow` (seeded by the migration).
 * Only `postTransaction` writes it, under a row lock. Always equals the sum of the account's entries.
 */
export const ledgerBalances = pgTable(
  "ledger_balances",
  {
    /** Core `accountKey`. */
    account: text("account").primaryKey(),
    playerId: uuid("player_id").unique().references(() => accounts.id),
    balance: bigint("balance", { mode: "number" }).notNull().default(0),
  },
  () => [check("ledger_balances_no_overdraft", sql`account in ('mint', 'burn') or balance >= 0`)],
);

/** Append-only (a trigger rejects UPDATE and DELETE). Write only through `postTransaction`. */
export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    actorId: uuid("actor_id").notNull().references(() => accounts.id),
    reason: text("reason"),
    note: text("note"),
    gameTag: text("game_tag"),
    gameTagKey: text("game_tag_key"),
    /** Set only on a `reversal`: the Transaction it undoes. Unique, so a Transaction is reversed at most once. */
    reversesId: uuid("reverses_id").unique().references((): AnyPgColumn => ledgerTransactions.id),
    seasonId: uuid("season_id").notNull().references(() => seasons.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ledger_transactions_season_idx").on(t.seasonId), index("ledger_transactions_game_tag_idx").on(t.gameTagKey)],
);

/** Append-only. `amount` is signed: positive chips in, negative chips out. Entries of one transaction sum to 0. */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    transactionId: uuid("transaction_id").notNull().references(() => ledgerTransactions.id),
    account: text("account").notNull().references(() => ledgerBalances.account),
    amount: bigint("amount", { mode: "number" }).notNull(),
  },
  (t) => [
    index("ledger_entries_account_idx").on(t.account, t.id),
    index("ledger_entries_transaction_idx").on(t.transactionId),
    check("ledger_entries_nonzero", sql`amount <> 0`),
  ],
);

/** A player's notification (the bell list). Written by `notify` in the same transaction as the event that caused it. */
export const notifications = pgTable(
  "notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    accountId: uuid("account_id").notNull().references(() => accounts.id),
    /** A core `NotificationKind`. */
    kind: text("kind").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => [index("notifications_account_idx").on(t.accountId, t.id)],
);

/**
 * Live events waiting to be published to Valkey. Rows commit with the transaction that caused them
 * (so a rollback leaves nothing) and are deleted once published. See `live.ts`.
 */
export const liveOutbox = pgTable("live_outbox", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  /** An account id, or "public". */
  target: text("target").notNull(),
  event: jsonb("event").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row (the `singleton` check): the Daily reward rates. Seeded by the migration; changed only by the admin rate editor. */
export const dailyRewardConfig = pgTable(
  "daily_reward_config",
  {
    singleton: boolean("singleton").primaryKey().default(true),
    base: bigint("base", { mode: "number" }).notNull(),
    step: bigint("step", { mode: "number" }).notNull(),
    cap: bigint("cap", { mode: "number" }).notNull(),
    updatedBy: uuid("updated_by").references(() => accounts.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("daily_reward_config_singleton", sql`${t.singleton}`)],
);

/** A Player's Streak. Keyed by Player only: it carries over between Seasons. */
export const dailyStreaks = pgTable("daily_streaks", {
  playerId: uuid("player_id").primaryKey().references(() => accounts.id),
  streak: integer("streak").notNull(),
  longest: integer("longest").notNull(),
  /** Bangkok calendar day of the last claim, `YYYY-MM-DD`. */
  lastClaimDay: date("last_claim_day", { mode: "string" }).notNull(),
});

/** One row per Daily reward claim. The unique key is what refuses a second claim on the same Bangkok day. */
export const dailyClaims = pgTable(
  "daily_claims",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    playerId: uuid("player_id").notNull().references(() => accounts.id),
    day: date("day", { mode: "string" }).notNull(),
    streak: integer("streak").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    transactionId: uuid("transaction_id").notNull().references(() => ledgerTransactions.id),
    seasonId: uuid("season_id").notNull().references(() => seasons.id),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("daily_claims_one_per_day").on(t.playerId, t.day)],
);

/**
 * Loan contracts. The terms (parties, principal, interest, total owed, due date, terms text, season,
 * lender signature) can never change: a database trigger rejects any UPDATE that touches them
 * (see the migration). Only `status`, `borrowerSignedAt`, `disbursementTransactionId`, `repaid` and
 * `closedAt` move, and `status` only along offered -> active|declined|cancelled, active -> repaid|written_off.
 * Overdue is NOT a column: it is derived from `dueAt`, the remaining amount and a clock.
 */
export const loans = pgTable(
  "loans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seasonId: uuid("season_id").notNull().references(() => seasons.id),
    lenderId: uuid("lender_id").notNull().references(() => accounts.id),
    borrowerId: uuid("borrower_id").notNull().references(() => accounts.id),
    principal: bigint("principal", { mode: "number" }).notNull(),
    interestPercent: integer("interest_percent").notNull(),
    /** principal + ceil(principal * interestPercent / 100); the database checks the formula. */
    totalOwed: bigint("total_owed", { mode: "number" }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    terms: text("terms").notNull().default(""),
    /** The Lender signs by offering. */
    lenderSignedAt: timestamp("lender_signed_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status", { enum: ["offered", "active", "repaid", "declined", "cancelled", "written_off"] }).notNull().default("offered"),
    borrowerSignedAt: timestamp("borrower_signed_at", { withTimezone: true }),
    disbursementTransactionId: uuid("disbursement_transaction_id").references(() => ledgerTransactions.id),
    /** Chips repaid so far; only ever grows, never above `totalOwed`. */
    repaid: bigint("repaid", { mode: "number" }).notNull().default(0),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    index("loans_lender_idx").on(t.lenderId),
    index("loans_borrower_idx").on(t.borrowerId),
    index("loans_season_status_idx").on(t.seasonId, t.status),
    check("loans_distinct_parties", sql`${t.lenderId} <> ${t.borrowerId}`),
    check("loans_principal_positive", sql`${t.principal} >= 1`),
    check("loans_interest_range", sql`${t.interestPercent} between 0 and 50`),
    check("loans_total_owed_formula", sql`${t.totalOwed} = ${t.principal} + (${t.principal} * ${t.interestPercent} + 99) / 100`),
    check("loans_repaid_range", sql`${t.repaid} between 0 and ${t.totalOwed}`),
    check("loans_repaid_iff_cleared", sql`(${t.status} = 'repaid') = (${t.repaid} = ${t.totalOwed})`),
    check("loans_signed_iff_started", sql`(${t.borrowerSignedAt} is not null) = (${t.status} in ('active', 'repaid', 'written_off'))`),
  ],
);

export type LoanRow = typeof loans.$inferSelect;

/** Append-only (a trigger rejects UPDATE and DELETE). Written with the loan's `repaid` in one transaction. */
export const loanRepayments = pgTable(
  "loan_repayments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    loanId: uuid("loan_id").notNull().references(() => loans.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    transactionId: uuid("transaction_id").notNull().references(() => ledgerTransactions.id),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("loan_repayments_loan_idx").on(t.loanId, t.id), check("loan_repayments_positive", sql`${t.amount} >= 1`)],
);

/**
 * A Payment request: one Requester asks each Payer for `amount` Chips, labelled with a Game tag.
 * Expiry is derived from `created_at` (core `requestExpiresAt`); nothing here stores a deadline.
 */
export const paymentRequests = pgTable(
  "payment_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requesterId: uuid("requester_id").notNull().references(() => accounts.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    gameTag: text("game_tag").notNull(),
    gameTagKey: text("game_tag_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("payment_requests_requester_idx").on(t.requesterId, t.createdAt), check("payment_requests_amount_positive", sql`${t.amount} > 0`)],
);

/** One Payer's share of a request. `status` is the stored state; read it through core `shareStatus`. */
export const paymentRequestShares = pgTable(
  "payment_request_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id").notNull().references(() => paymentRequests.id),
    payerId: uuid("payer_id").notNull().references(() => accounts.id),
    /** pending | paid | declined | expired | cancelled (core `ShareStatus`). */
    status: text("status").notNull().default("pending"),
    /** The `game` Transaction that paid it. Unique: one Transaction pays at most one share. */
    transactionId: uuid("transaction_id").unique().references(() => ledgerTransactions.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    unique("payment_request_shares_one_per_payer").on(t.requestId, t.payerId),
    index("payment_request_shares_payer_idx").on(t.payerId, t.status),
    check("payment_request_shares_status", sql`${t.status} in ('pending', 'paid', 'declined', 'expired', 'cancelled')`),
    check("payment_request_shares_paid_has_transaction", sql`(${t.status} = 'paid') = (${t.transactionId} is not null)`),
  ],
);

/**
 * A Challenge: the text to type, an admin-funded Prize, an optional Entry fee and the open window.
 * `status` is the stored lifecycle (core `ChallengeStatus`): `open` until the settlement sweep or an
 * Admin closes it, `running` is a Live race state (#14). A closed window does not change `status` —
 * reads and the sweep derive it, exactly like a Payment request past its TTL.
 *
 * A Live race (`mode: "race"`, #14) reuses every money column: the Admin starts the race from the
 * lobby (status flips to `running`, `startsAt` is set one countdown ahead), the server reveals the
 * text at `startsAt` (`revealedAt`), and the typing window runs `timeLimitMs` from `startsAt`.
 * Async rows never carry the race fields (checked in the database).
 */
export const challenges = pgTable(
  "challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seasonId: uuid("season_id").notNull().references(() => seasons.id),
    createdBy: uuid("created_by").notNull().references(() => accounts.id),
    /** The text to type, trimmed at creation. Judged by Unicode code point (core `scoreAttempt`). Hidden for a race until the reveal. */
    text: text("text").notNull(),
    /** Chips from Mint paid to the winner on top of the Pot. */
    prize: bigint("prize", { mode: "number" }).notNull(),
    /** Chips each entrant pays into Escrow (0 = free entry). */
    entryFee: bigint("entry_fee", { mode: "number" }).notNull(),
    opensAt: timestamp("opens_at", { withTimezone: true }).notNull(),
    closesAt: timestamp("closes_at", { withTimezone: true }).notNull(),
    /** Core `ChallengeMode`: an open window ("async") or a Live race ("race"). */
    mode: text("mode", { enum: ["async", "race"] }).notNull().default("async"),
    /** Live race only: the server-set start moment (reveal time), set when the Admin starts the race. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    /** Live race only: the typing window in milliseconds, running from `startsAt` for everyone. */
    timeLimitMs: integer("time_limit_ms"),
    /** Live race only: set once the server has pushed the text to the entrants' sockets. */
    revealedAt: timestamp("revealed_at", { withTimezone: true }),
    status: text("status", { enum: ["open", "running", "settled", "cancelled"] }).notNull().default("open"),
    /** Set by settlement. Null when the window closed with no attempts (fees are refunded instead). */
    winnerId: uuid("winner_id").references(() => accounts.id),
    winningAttemptId: uuid("winning_attempt_id").references((): AnyPgColumn => challengeAttempts.id),
    /** The `challenge_prize` Transaction (winner) — the refunds post one `challenge_refund` per entrant. */
    payoutTransactionId: uuid("payout_transaction_id").references(() => ledgerTransactions.id),
    /** The Admin's Reason, required when cancelling. */
    cancelReason: text("cancel_reason"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("challenges_season_status_idx").on(t.seasonId, t.status),
    index("challenges_close_idx").on(t.closesAt),
    check("challenges_prize_positive", sql`${t.prize} >= 1`),
    check("challenges_fee_non_negative", sql`${t.entryFee} >= 0`),
    check("challenges_window_ordered", sql`${t.closesAt} > ${t.opensAt}`),
    check("challenges_status", sql`${t.status} in ('open', 'running', 'settled', 'cancelled')`),
    check("challenges_mode", sql`${t.mode} in ('async', 'race')`),
    check("challenges_cancelled_has_reason", sql`(${t.status} = 'cancelled') = (${t.cancelReason} is not null)`),
    check("challenges_race_fields_iff_race", sql`(${t.mode} = 'race') = (${t.timeLimitMs} is not null)`),
    check("challenges_async_has_no_race_clock", sql`${t.mode} = 'race' or (${t.startsAt} is null and ${t.revealedAt} is null)`),
    check("challenges_time_limit_positive", sql`${t.timeLimitMs} is null or ${t.timeLimitMs} > 0`),
    check("challenges_reveal_after_start", sql`${t.revealedAt} is null or ${t.startsAt} is not null`),
  ],
);

export type ChallengeRow = typeof challenges.$inferSelect;

/** One Player's paid seat in a Challenge. Append-only (a trigger rejects UPDATE and DELETE). */
export const challengeEntrants = pgTable(
  "challenge_entrants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    challengeId: uuid("challenge_id").notNull().references(() => challenges.id),
    playerId: uuid("player_id").notNull().references(() => accounts.id),
    /** The `challenge_entry` Transaction paying the fee. Null when the fee is 0. */
    transactionId: uuid("transaction_id").references(() => ledgerTransactions.id),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("challenge_entrants_one_seat").on(t.challengeId, t.playerId),
    index("challenge_entrants_player_idx").on(t.playerId),
  ],
);

/**
 * The one Attempt of an entrant. `text` is exactly as typed (never trimmed), `keystrokes` holds the
 * recorded timings. Append-only (a trigger rejects UPDATE and DELETE). Scores are server-computed.
 */
export const challengeAttempts = pgTable(
  "challenge_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    challengeId: uuid("challenge_id").notNull().references(() => challenges.id),
    playerId: uuid("player_id").notNull().references(() => accounts.id),
    text: text("text").notNull(),
    /** Core `Keystroke` objects: `at` is the ms offset from the attempt's first keystroke. */
    keystrokes: jsonb("keystrokes").$type<Record<string, unknown>[]>().notNull().default([]),
    durationMs: integer("duration_ms").notNull(),
    wpm: doublePrecision("wpm").notNull(),
    accuracy: doublePrecision("accuracy").notNull(),
    score: doublePrecision("score").notNull(),
    /** Server clock at receipt: the finish timestamp a tie-break trusts. */
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("challenge_attempts_one_per_entrant").on(t.challengeId, t.playerId),
    index("challenge_attempts_rank_idx").on(t.challengeId, t.score),
    check("challenge_attempts_duration_positive", sql`${t.durationMs} >= 1`),
    check("challenge_attempts_score_non_negative", sql`${t.score} >= 0 and ${t.accuracy} between 0 and 1`),
  ],
);
