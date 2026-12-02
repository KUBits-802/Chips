export type AuditEventView = {
  id: number;
  at: string;
  kind: string;
  actor: { id: string; username: string } | null;
  subject: { id: string; username: string } | null;
  reason: string | null;
  payload: Record<string, unknown>;
};

/** Filter options. Keep in step with core `AUDIT_KINDS`. */
export const kindOptions: { value: string; label: string }[] = [
  { value: "account.signed_up", label: "Signed up" },
  { value: "account.approved", label: "Approved" },
  { value: "account.rejected", label: "Rejected" },
  { value: "account.frozen", label: "Frozen" },
  { value: "account.unfrozen", label: "Unfrozen" },
  { value: "account.password_reset", label: "Password reset" },
  { value: "account.admin_created", label: "Admin created" },
  { value: "season.started", label: "Season started" },
  { value: "season.ended", label: "Season ended" },
  { value: "chips.season_started", label: "Starting balance minted" },
  { value: "chips.transferred", label: "Transfer" },
  { value: "chips.tipped", label: "Tip" },
  { value: "chips.game_settled", label: "Game transfer" },
  { value: "chips.daily_reward_claimed", label: "Daily reward" },
  { value: "daily_reward.rate_changed", label: "Daily reward rates changed" },
  { value: "request.created", label: "Request created" },
  { value: "request.paid", label: "Request paid" },
  { value: "request.declined", label: "Request declined" },
  { value: "request.cancelled", label: "Request cancelled" },
  { value: "request.expired", label: "Request expired" },
  { value: "chips.granted", label: "Grant" },
  { value: "chips.removed", label: "Removal" },
  { value: "chips.reversed", label: "Reversal" },
  { value: "loan.offered", label: "Loan offered" },
  { value: "loan.signed", label: "Loan signed" },
  { value: "loan.declined", label: "Loan declined" },
  { value: "loan.cancelled", label: "Loan cancelled" },
  { value: "chips.loan_disbursed", label: "Loan paid out" },
  { value: "chips.loan_repaid", label: "Loan repayment" },
  { value: "loan.repaid", label: "Loan fully repaid" },
  { value: "loan.written_off", label: "Loan written off" },
  { value: "challenge.created", label: "Challenge created" },
  { value: "challenge.joined", label: "Challenge joined" },
  { value: "challenge.attempted", label: "Attempt submitted" },
  { value: "challenge.settled", label: "Challenge settled" },
  { value: "challenge.cancelled", label: "Challenge cancelled" },
  { value: "race.started", label: "Race started" },
];

/** Ledger Audit events (core `TRANSACTION_KINDS`): `{actor}` and `{subject}` are filled in. */
const chipEvents: Record<string, string> = {
  "chips.transferred": "{actor} sent chips to {subject}",
  "chips.tipped": "{actor} tipped {subject}",
  "chips.game_settled": "{actor} settled a game with {subject}",
  "chips.daily_reward_claimed": "{actor} claimed the daily reward",
  "chips.granted": "{actor} granted chips to {subject}",
  "chips.removed": "{actor} removed chips from {subject}",
  "chips.reversed": "{actor} reversed a transaction",
  "chips.loan_disbursed": "{actor} received a loan",
  "chips.loan_repaid": "{actor} repaid a loan",
  "chips.loan_written_off": "A loan was written off",
  "chips.challenge_entered": "{actor} paid a challenge entry fee",
  "chips.challenge_prize_paid": "{subject} won a challenge prize",
  "chips.challenge_refunded": "{subject} got a challenge refund",
  "chips.season_reset": "Chips were burned at season end",
  "chips.season_started": "{subject} received the starting balance",
};

const payloadNumber = (e: AuditEventView, key: string): string => {
  const value = e.payload[key];
  return typeof value === "number" ? value.toLocaleString("en-US") : "?";
};

/** The headline of an Audit event, e.g. "admin approved bob". Unknown kinds fall back to the raw kind. */
export const describeEvent = (e: AuditEventView): string => {
  const actor = e.actor?.username ?? "someone";
  const subject = e.subject?.username ?? "someone";
  switch (e.kind) {
    case "account.signed_up":
      return `${actor} signed up`;
    case "account.approved":
      return `${actor} approved ${subject}`;
    case "account.rejected":
      return `${actor} rejected ${subject}`;
    case "account.frozen":
      return `${actor} froze ${subject}`;
    case "account.unfrozen":
      return `${actor} unfroze ${subject}`;
    case "account.password_reset":
      return `${actor} reset the password of ${subject}`;
    case "account.admin_created":
      return `${actor} created admin ${subject}`;
    case "season.started":
      return `${actor} started a season`;
    case "season.ended":
      return `${actor} ended the season`;
    case "loan.offered":
      return `${actor} offered ${subject} a loan of ${payloadNumber(e, "principal")} chips`;
    case "loan.signed":
      return `${actor} signed a loan from ${subject}`;
    case "loan.declined":
      return `${actor} declined a loan from ${subject}`;
    case "loan.cancelled":
      return e.payload.because === "season_ended" ? `A loan offer to ${subject} was cancelled at season end` : `${actor} cancelled a loan offer to ${subject}`;
    case "loan.repaid":
      return `${actor} fully repaid a loan from ${subject}`;
    case "loan.written_off":
      return `${actor} wrote off ${subject}'s loan at season end`;
    case "daily_reward.rate_changed":
      return `${actor} changed the daily reward rates`;
    case "request.created":
      return `${actor} asked ${subject} for chips`;
    case "request.paid":
      return `${actor} paid ${subject}'s request`;
    case "request.declined":
      return `${actor} declined ${subject}'s request`;
    case "request.cancelled":
      return `${actor} cancelled a request to ${subject}`;
    case "request.expired":
      return `A request to ${subject} expired`;
    case "challenge.created":
      return `${actor} created a challenge`;
    case "challenge.joined":
      return `${actor} joined a challenge`;
    case "challenge.attempted":
      return `${actor} submitted an attempt`;
    case "challenge.settled": {
      if (e.payload.outcome === "won" && typeof e.payload.winner === "string") return `A challenge was settled — ${e.payload.winner} won`;
      return `A challenge was settled and the entry fees went back`;
    }
    case "challenge.cancelled":
      return `${actor} cancelled a challenge`;
    case "race.started":
      return `${actor} started a race`;
    default:
      if (chipEvents[e.kind]) return chipEvents[e.kind]!.replace("{actor}", actor).replace("{subject}", subject);
      return `${actor}: ${e.kind}`;
  }
};
