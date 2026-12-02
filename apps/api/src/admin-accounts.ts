import { and, asc, desc, eq } from "drizzle-orm";
import { Elysia, t } from "elysia";
import {
  decideFreeze,
  parsePassword,
  parseReason,
  parseSignupInput,
  type AccountStatus,
  type FreezeDecision,
  type FreezeError,
  type Result,
} from "@chips/core";
import { recordAuditEvent } from "./audit.ts";
import type { Deps } from "./app.ts";
import type { Db } from "./db/client.ts";
import { accounts, auditEvents, type AccountRow } from "./db/schema.ts";
import { destroyAccountSessions } from "./sessions.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Admin's Reason a frozen or rejected account sees on its status screen; null for other statuses. */
export const statusReason = async (
  db: Db,
  account: { id: string; status: AccountStatus },
): Promise<string | null> => {
  const kind = account.status === "frozen" ? "account.frozen" : account.status === "rejected" ? "account.rejected" : null;
  if (!kind) return null;
  const [row] = await db
    .select({ reason: auditEvents.reason })
    .from(auditEvents)
    .where(and(eq(auditEvents.subjectId, account.id), eq(auditEvents.kind, kind)))
    .orderBy(desc(auditEvents.id))
    .limit(1);
  return row?.reason ?? null;
};

type ReasonFailure = { ok: false; code: 400; error: "reason_required" };
type NotFound = { ok: false; code: 404; error: "not_found" };

const applyFreeze = (
  db: Db,
  input: { id: string; adminId: string; decision: FreezeDecision; reason: string },
): Promise<Result<{ username: string; status: "active" | "frozen" }, FreezeError | { kind: "not_found" }>> =>
  db.transaction(async (tx) => {
    const [target] = await tx.select().from(accounts).where(eq(accounts.id, input.id)).for("update");
    if (!target || target.role !== "player") return { ok: false, error: { kind: "not_found" } } as const;
    const next = decideFreeze(target.status, input.decision);
    if (!next.ok) return next;
    await tx.update(accounts).set({ status: next.value }).where(eq(accounts.id, target.id));
    await recordAuditEvent(tx, {
      kind: input.decision === "freeze" ? "account.frozen" : "account.unfrozen",
      actorId: input.adminId,
      subjectId: target.id,
      reason: input.reason,
      payload: { username: target.username },
    });
    return { ok: true, value: { username: target.username, status: next.value } } as const;
  });

/**
 * Admin account controls: list accounts, freeze, unfreeze, reset a password, create an admin.
 * `currentSession` is the app's cookie-to-account lookup.
 */
export const adminAccounts = (
  deps: Deps,
  currentSession: (cookie: Record<string, { value?: unknown }>) => Promise<{ account: AccountRow; sessionId: string } | null>,
) => {
  const { db, valkey, keys } = deps;

  const parseTarget = (id: string, rawReason: string): ReasonFailure | NotFound | { ok: true; reason: string } => {
    if (!UUID.test(id)) return { ok: false, code: 404, error: "not_found" };
    const reason = parseReason(rawReason);
    return reason.ok ? { ok: true, reason: reason.value } : { ok: false, code: 400, error: "reason_required" };
  };

  return new Elysia({ name: "admin-accounts" })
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
    .get(
      "/admin/accounts",
      () =>
        db
          .select({ id: accounts.id, username: accounts.username, role: accounts.role, status: accounts.status, createdAt: accounts.createdAt })
          .from(accounts)
          .orderBy(asc(accounts.username)),
      { admin: true },
    )
    .post(
      "/admin/accounts/:id/freeze",
      async (ctx) => {
        const input = parseTarget(ctx.params.id, ctx.body.reason);
        if (!input.ok) return ctx.status(input.code, { error: input.error });
        const outcome = await applyFreeze(db, { id: ctx.params.id, adminId: ctx.account.id, decision: "freeze", reason: input.reason });
        if (outcome.ok) return outcome.value;
        return outcome.error.kind === "not_found"
          ? ctx.status(404, { error: "not_found" as const })
          : ctx.status(409, { error: "not_active" as const });
      },
      { admin: true, body: t.Object({ reason: t.String() }) },
    )
    .post(
      "/admin/accounts/:id/unfreeze",
      async (ctx) => {
        const input = parseTarget(ctx.params.id, ctx.body.reason);
        if (!input.ok) return ctx.status(input.code, { error: input.error });
        const outcome = await applyFreeze(db, { id: ctx.params.id, adminId: ctx.account.id, decision: "unfreeze", reason: input.reason });
        if (outcome.ok) return outcome.value;
        return outcome.error.kind === "not_found"
          ? ctx.status(404, { error: "not_found" as const })
          : ctx.status(409, { error: "not_frozen" as const });
      },
      { admin: true, body: t.Object({ reason: t.String() }) },
    )
    .post(
      "/admin/accounts/:id/reset-password",
      async ({ params, body, account, status }) => {
        const input = parseTarget(params.id, body.reason);
        if (!input.ok) return status(input.code, { error: input.error });
        const password = parsePassword(body.password);
        if (!password.ok) return status(400, { error: password.error.kind });
        const passwordHash = await Bun.password.hash(password.value);
        const username = await db.transaction(async (tx) => {
          const [target] = await tx.select().from(accounts).where(eq(accounts.id, params.id)).for("update");
          if (!target || target.role !== "player") return null;
          await tx.update(accounts).set({ passwordHash }).where(eq(accounts.id, target.id));
          await recordAuditEvent(tx, {
            kind: "account.password_reset",
            actorId: account.id,
            subjectId: target.id,
            reason: input.reason,
            payload: { username: target.username },
          });
          return target.username;
        });
        if (username === null) return status(404, { error: "not_found" as const });
        // After commit; the sessions of the old password must not survive. Idempotent if it fails and is retried.
        await destroyAccountSessions(valkey, keys, params.id);
        return { username };
      },
      { admin: true, body: t.Object({ reason: t.String(), password: t.String() }) },
    )
    .post(
      "/admin/admins",
      async ({ body, account, status }) => {
        const reason = parseReason(body.reason);
        if (!reason.ok) return status(400, { error: reason.error.kind });
        const input = parseSignupInput(body);
        if (!input.ok) return status(400, { error: input.error.kind });
        const passwordHash = await Bun.password.hash(input.value.password);
        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(accounts)
            .values({ username: input.value.username, passwordHash, role: "admin", status: "active" })
            .onConflictDoNothing()
            .returning({ id: accounts.id, username: accounts.username, role: accounts.role, status: accounts.status });
          if (!row) return null;
          await recordAuditEvent(tx, {
            kind: "account.admin_created",
            actorId: account.id,
            subjectId: row.id,
            reason: reason.value,
            payload: { username: row.username },
          });
          return row;
        });
        return created ?? status(409, { error: "username_taken" as const });
      },
      { admin: true, body: t.Object({ username: t.String(), password: t.String(), reason: t.String() }) },
    );
};
