import { checkChipAction } from "@chips/core";
import type { Context } from "elysia";
import type { AccountRow } from "./db/schema.ts";

/** The signed-in session the guards hand to handlers. */
export type Session = { account: AccountRow; sessionId: string };
export type CurrentSession = (cookie: Record<string, { value?: unknown }>) => Promise<Session | null>;

/**
 * The pieces of the macro `resolve` context the guards touch. Typed with Elysia's own
 * `Context` so a guard's statuses and its context contribution (`account`, `sessionId`)
 * are exactly what the inline copies used to produce.
 */
type ResolveContext = Pick<Context, "cookie" | "status">;

/**
 * Route guard bodies, shared by every route plugin (macros do not cross plugin boundaries,
 * but these factories return the macro definition objects each plugin wires into `.macro`).
 *
 *   auth:   any signed-in account except a rejected one (401 otherwise). Pending and frozen pass.
 *   member: approved accounts only: admins, active and frozen players (403 not_approved).
 *   player: chip actions: active players only. 403 account_frozen | not_approved | forbidden (admins hold no chips).
 *   admin:  active admins only (403 forbidden).
 */

export const authGuard = (currentSession: CurrentSession) => ({
  async resolve({ cookie, status }: ResolveContext) {
    const session = await currentSession(cookie);
    if (!session) return status(401, { error: "unauthenticated" as const });
    return session;
  },
});

export const memberGuard = (currentSession: CurrentSession) => ({
  async resolve({ cookie, status }: ResolveContext) {
    const session = await currentSession(cookie);
    if (!session) return status(401, { error: "unauthenticated" as const });
    if (session.account.status === "pending") return status(403, { error: "not_approved" as const });
    return session;
  },
});

export const playerGuard = (currentSession: CurrentSession) => ({
  async resolve({ cookie, status }: ResolveContext) {
    const session = await currentSession(cookie);
    if (!session) return status(401, { error: "unauthenticated" as const });
    const allowed = checkChipAction(session.account);
    if (!allowed.ok) return status(403, { error: allowed.error.kind });
    return session;
  },
});

export const adminGuard = (currentSession: CurrentSession) => ({
  async resolve({ cookie, status }: ResolveContext) {
    const session = await currentSession(cookie);
    if (!session) return status(401, { error: "unauthenticated" as const });
    if (session.account.role !== "admin" || session.account.status !== "active")
      return status(403, { error: "forbidden" as const });
    return session;
  },
});
