import { LEDGER_AUDIT_KINDS } from "./ledger.ts";
import { SEASON_AUDIT_KINDS } from "./season.ts";
import { DAILY_REWARD_AUDIT_KINDS } from "./daily-reward.ts";
import { LOAN_AUDIT_KINDS } from "./loan.ts";
import { REQUEST_AUDIT_KINDS } from "./payment-request.ts";
import { CHALLENGE_AUDIT_KINDS } from "./challenge.ts";

/**
 * Audit event kinds, `<domain>.<past_tense_action>` in snake_case with one dot.
 * Every later ticket adds its kinds here; the store only accepts kinds from this list.
 */
export const AUDIT_KINDS = [
  "account.signed_up",
  "account.approved",
  "account.rejected",
  "account.frozen",
  "account.unfrozen",
  "account.password_reset",
  "account.admin_created",
] as const;

/** Kinds owned by other modules: one per Ledger transaction kind, plus the Season events. */
const MODULE_AUDIT_KINDS = [
  ...LEDGER_AUDIT_KINDS,
  ...SEASON_AUDIT_KINDS,
  ...DAILY_REWARD_AUDIT_KINDS,
  ...REQUEST_AUDIT_KINDS,
  ...LOAN_AUDIT_KINDS,
  ...CHALLENGE_AUDIT_KINDS,
] as const;

export type AuditKind = (typeof AUDIT_KINDS)[number] | (typeof MODULE_AUDIT_KINDS)[number];

export const isAuditKind = (value: string): value is AuditKind =>
  (AUDIT_KINDS as readonly string[]).includes(value) || (MODULE_AUDIT_KINDS as readonly string[]).includes(value);
