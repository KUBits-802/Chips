import { bigserial, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
    /** Which Season it happened in. Seasons arrive later; add the foreign key with them. */
    seasonId: uuid("season_id"),
  },
  (t) => [
    index("audit_events_kind_idx").on(t.kind),
    index("audit_events_actor_idx").on(t.actorId),
    index("audit_events_subject_idx").on(t.subjectId),
    index("audit_events_season_idx").on(t.seasonId),
  ],
);

export type AuditEventRow = typeof auditEvents.$inferSelect;
