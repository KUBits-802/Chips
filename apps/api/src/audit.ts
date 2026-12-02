import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuditKind } from "@chips/core";
import type { Db, Tx } from "./db/client.ts";
import { accounts, auditEvents } from "./db/schema.ts";

export type NewAuditEvent = {
  readonly kind: AuditKind;
  /** The account that did it. */
  readonly actorId: string;
  /** The account it is about, when that is not the actor. */
  readonly subjectId?: string;
  /** Required for every Admin action (validate with core `parseReason` before calling). */
  readonly reason?: string;
  /** Kind-specific facts. Keep it small and JSON-safe. */
  readonly payload?: Record<string, unknown>;
  readonly seasonId?: string;
};

/**
 * Record an Audit event. This is the ONLY way events are written.
 *
 * It takes a `Tx`, not a `Db`, so the event can only be written inside the same
 * database transaction as the action it records: both commit or neither does.
 *
 *   await db.transaction(async (tx) => {
 *     await doTheAction(tx);
 *     await recordAuditEvent(tx, { kind: "account.approved", actorId, subjectId, reason });
 *   });
 */
export const recordAuditEvent = async (tx: Tx, event: NewAuditEvent): Promise<void> => {
  await tx.insert(auditEvents).values({
    kind: event.kind,
    actorId: event.actorId,
    subjectId: event.subjectId ?? null,
    reason: event.reason ?? null,
    payload: event.payload ?? {},
    seasonId: event.seasonId ?? null,
  });
};

export type AuditFilter = {
  /** Normalized username; matches events where this account is the actor or the subject. */
  readonly player?: string;
  readonly kind?: AuditKind;
  readonly seasonId?: string;
  /** Return events with an id below this (cursor). */
  readonly before?: number;
  readonly limit: number;
};

export type AuditEventView = {
  readonly id: number;
  readonly at: string;
  readonly kind: string;
  readonly actor: { readonly id: string; readonly username: string } | null;
  readonly subject: { readonly id: string; readonly username: string } | null;
  readonly reason: string | null;
  readonly payload: Record<string, unknown>;
  readonly seasonId: string | null;
};

const person = (id: string | null, username: string | null) => (id && username ? { id, username } : null);

/** Newest first. Fetches one extra row to know whether another page exists. */
export const listAuditEvents = async (
  db: Db,
  filter: AuditFilter,
): Promise<{ events: AuditEventView[]; nextBefore: number | null }> => {
  const actor = alias(accounts, "actor");
  const subject = alias(accounts, "subject");
  const conditions = [
    filter.kind ? eq(auditEvents.kind, filter.kind) : undefined,
    filter.seasonId ? eq(auditEvents.seasonId, filter.seasonId) : undefined,
    filter.before !== undefined ? lt(auditEvents.id, filter.before) : undefined,
    filter.player ? or(eq(actor.username, filter.player), eq(subject.username, filter.player)) : undefined,
  ];
  const rows = await db
    .select({
      id: auditEvents.id,
      at: sql<string>`to_char(${auditEvents.at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      kind: auditEvents.kind,
      actorId: actor.id,
      actorName: actor.username,
      subjectId: subject.id,
      subjectName: subject.username,
      reason: auditEvents.reason,
      payload: auditEvents.payload,
      seasonId: auditEvents.seasonId,
    })
    .from(auditEvents)
    .leftJoin(actor, eq(auditEvents.actorId, actor.id))
    .leftJoin(subject, eq(auditEvents.subjectId, subject.id))
    .where(and(...conditions))
    .orderBy(desc(auditEvents.id))
    .limit(filter.limit + 1);

  const page = rows.slice(0, filter.limit);
  const events = page.map(
    (r): AuditEventView => ({
      id: r.id,
      at: r.at,
      kind: r.kind,
      actor: person(r.actorId, r.actorName),
      subject: person(r.subjectId, r.subjectName),
      reason: r.reason,
      payload: r.payload,
      seasonId: r.seasonId,
    }),
  );
  return { events, nextBefore: rows.length > filter.limit ? (events.at(-1)?.id ?? null) : null };
};
