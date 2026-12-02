/**
 * Live updates: the shapes that cross the WebSocket and live in the notifications table.
 * Types only, so the server, the tests and the web app share one definition.
 */

/**
 * Notification kinds and the `data` each carries. To add a kind, add one entry here,
 * call `notify(tx, accountId, {kind, data})` on the server, and word it in the web `describeNotification`.
 */
export type NotificationData = {
  /** Chips arrived by a transfer or a game transfer. */
  "transfer.received": { from: string; amount: number; note?: string; gameTag?: string; transactionId: string };
  /** Chips arrived as a tip (a gold celebration). */
  "tip.received": { from: string; amount: number; message?: string; transactionId: string };
  /** A Lender offered the Borrower a Loan contract. */
  "loan.offered": { from: string; loanId: string; principal: number; totalOwed: number };
  /** The Borrower signed: the Lender's chips moved. */
  "loan.signed": { from: string; loanId: string; principal: number };
  /** The Borrower declined the offer. */
  "loan.declined": { from: string; loanId: string };
  /** The Lender withdrew an offer, or a Season ended with the offer unsigned. */
  "loan.cancelled": { from: string; loanId: string };
  /** The Borrower paid part of the Total owed. */
  "loan.repayment": { from: string; loanId: string; amount: number; remaining: number };
  /** The Total owed is fully paid (a gold celebration for the Lender). */
  "loan.repaid": { from: string; loanId: string; amount: number };
  /** A Season ended with the loan unpaid; sent to both parties. */
  "loan.written_off": { from: string; loanId: string; remaining: number };
  /** A Payment request asks the Payer for chips. `from` is the Requester. */
  "request.received": { from: string; amount: number; gameTag: string; requestId: string; shareId: string };
  /** A Payer paid their share. `from` is the Payer. */
  "request.paid": { from: string; amount: number; gameTag: string; requestId: string; shareId: string; transactionId: string };
  /** A Payer declined their share. `from` is the Payer. */
  "request.declined": { from: string; amount: number; gameTag: string; requestId: string; shareId: string };
  /** The Requester cancelled the share, or the Season ended. `from` is the Requester. */
  "request.cancelled": { from: string; amount: number; gameTag: string; requestId: string; shareId: string; reason?: "season_ended" };
  /** The Player won a Challenge: the Prize from Mint plus the whole Pot (a gold celebration). */
  "challenge.won": { challengeId: string; prize: number; pot: number; total: number };
  /** A Challenge settled with someone else winning, or with nothing paid out. `refund` is the Player's returned Entry fee; `race` marks a Live race that ended with no accurate finish. */
  "challenge.result": { challengeId: string; winner: string | null; refund: number; race?: boolean };
  /** An Admin cancelled the Challenge; the Entry fee is refunded. */
  "challenge.cancelled": { challengeId: string; reason: string; refund: number };
  /** The Admin started a Live race: the same server-set countdown for everyone, text withheld until the start moment. */
  "race.starting": { challengeId: string; startsAt: string; serverNow: string; timeLimitMs: number };
};

export type NotificationKind = keyof NotificationData;

export type NotificationEvent = { [K in NotificationKind]: { kind: K; data: NotificationData[K] } }[NotificationKind];

/** A stored notification as the API and the socket send it. */
export type NotificationView = NotificationEvent & {
  id: number;
  /** ISO timestamp. */
  at: string;
  read: boolean;
};

/** A public feed item: every connected member sees it. */
export type FeedItem = { kind: "tip"; from: string; to: string; amount: number; message?: string; at: string };

/** One message from the server to a connected client. */
export type LiveEvent =
  /** Sent once per connection, read from Postgres: the state to start from. `balance` is null for admins. */
  | { type: "hello"; balance: number | null; unread: number }
  /** The player's Balance changed. Carries the new value. */
  | { type: "balance"; balance: number }
  | { type: "notification"; notification: NotificationView }
  | { type: "feed"; item: FeedItem }
  /**
   * A Live race's text reveal, sent to each entrant's socket exactly at the start moment (the
   * server's clock, never a client timer). This is the only way the race text crosses the wire.
   */
  | { type: "race.started"; data: { challengeId: string; text: string; timeLimitMs: number; startedAt: string } }
  /** One racer's progress in a live race, fanned out to every entrant's socket. Display only: the server re-scores every Attempt. */
  | { type: "race.progress"; data: { challengeId: string; playerId: string; player: string; typed: number; total: number } };

/** Who receives an event: one account, or everyone connected. */
export type LiveTarget = { account: string } | "public";
