import { Elysia, t } from "elysia";
import { checkChipAction, isAuditKind, normalizeUsername, parseLoginInput, parseReason, parseSignupInput } from "@chips/core";
import { listAuditEvents } from "./audit.ts";
import { findAccountById, findAccountByUsername } from "./accounts.ts";
import type { Db } from "./db/client.ts";
import { getBalance, listHistory } from "./ledger.ts";
import { allowSignup, checkLogin, clearLoginFailures, recordLoginFailure } from "./rate-limit.ts";
import { createSession, destroySession, lookupSession, SESSION_TTL_SECONDS } from "./sessions.ts";
import { adminAccounts, statusReason } from "./admin-accounts.ts";
import { liveRoutes } from "./live-routes.ts";
import { transfers } from "./transfers.ts";
import { adminChips } from "./admin-chips.ts";
import { dailyReward, systemClock } from "./daily-reward.ts";
import { loanRoutes } from "./loans.ts";
import { paymentRequestRoutes } from "./payment-requests.ts";
import { challengeRoutes } from "./challenges.ts";
import { leaderboardRoutes } from "./leaderboard.ts";
import { applySignupDecision, createPendingPlayer, listPendingSignups } from "./signups.ts";
import { startSeason } from "./season-start.ts";
import { endSeason, getSeasonStandings } from "./season-end.ts";
import { currentSeason, listSeasons, toSeasonView } from "./seasons.ts";
import { serveSpa } from "./static.ts";
import type { Keys, Valkey } from "./valkey.ts";

export type Deps = {
  readonly db: Db;
  readonly valkey: Valkey;
  readonly keys: Keys;
  /** Connection URL of the same Valkey, for the live-update subscriber (a subscribed connection cannot also publish). */
  readonly valkeyUrl: string;
  readonly cookieSecure: boolean;
  /** When set, non-/api requests serve the built SPA from this directory. */
  readonly webDist?: string;
  /** The clock for time-dependent rules (the Daily reward). Default: the system clock. Tests inject their own. */
  readonly now?: () => Date;
};

const SESSION_COOKIE = "sid";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Verifying against this when the username is unknown keeps timing similar.
const DUMMY_HASH = await Bun.password.hash("not-a-real-password");

const clientIp = (request: Request): string =>
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

/** The typed API surface. Eden Treaty's `App` type comes from this, not from `createApp`. */
export const createApi = (deps: Deps) => {
  const { db, valkey, keys } = deps;

  /** The session behind the cookie, or null. A rejected account never has one. */
  const currentSession = async (cookie: Record<string, { value?: unknown }>) => {
    const sessionId = cookie[SESSION_COOKIE]?.value;
    const accountId = typeof sessionId === "string" ? await lookupSession(valkey, keys, sessionId) : null;
    const account = accountId ? await findAccountById(db, accountId) : undefined;
    if (typeof sessionId !== "string" || !account || account.status === "rejected") return null;
    return { account, sessionId };
  };

  type Decided =
    | { ok: true; value: { username: string; status: "active" | "rejected" } }
    | { ok: false; code: 400 | 404 | 409; error: "not_found" | "reason_required" | "not_pending" };

  const decideSignupRoute = async (
    decision: "approve" | "reject",
    id: string,
    rawReason: string,
    adminId: string,
  ): Promise<Decided> => {
    if (!UUID.test(id)) return { ok: false, code: 404, error: "not_found" };
    const reason = parseReason(rawReason);
    if (!reason.ok) return { ok: false, code: 400, error: reason.error.kind };
    const outcome = await applySignupDecision(db, { accountId: id, adminId, decision, reason: reason.value });
    if (outcome.ok) return outcome;
    return outcome.error.kind === "not_found"
      ? { ok: false, code: 404, error: "not_found" }
      : { ok: false, code: 409, error: "not_pending" };
  };

  const startSession = async (cookie: Record<string, { set: (o: object) => unknown }>, accountId: string) => {
    const sessionId = await createSession(valkey, keys, accountId);
    cookie[SESSION_COOKIE]!.set({
      value: sessionId,
      httpOnly: true,
      sameSite: "lax",
      secure: deps.cookieSecure,
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
    });
  };

  return new Elysia({ prefix: "/api" })
    .macro({
      /**
       * Route guards, weakest to strongest. Each gives the handler `account` and `sessionId`.
       *   auth:   any signed-in account except a rejected one (401 otherwise). Pending and frozen pass.
       *   member: approved accounts only: admins, active and frozen players (403 not_approved).
       *   admin:  active admins only (403 forbidden).
       */
      auth: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          return session;
        },
      },
      member: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.status === "pending") return status(403, { error: "not_approved" as const });
          return session;
        },
      },
      /** Chip actions: active players only. 403 account_frozen | not_approved | forbidden (admins hold no chips). */
      player: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          const allowed = checkChipAction(session.account);
          if (!allowed.ok) return status(403, { error: allowed.error.kind });
          return session;
        },
      },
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
    .post(
      "/auth/login",
      async ({ body, request, cookie, status }) => {
        const input = parseLoginInput(body);
        if (!input.ok) return status(400, { error: input.error.kind });
        const { username, password } = input.value;
        const ip = clientIp(request);

        const throttle = await checkLogin(valkey, keys, ip, username);
        if (!throttle.ok) return status(429, { error: throttle.error.kind });

        const account = await findAccountByUsername(db, username);
        const valid = await Bun.password.verify(password, account?.passwordHash ?? DUMMY_HASH);
        if (!account || !valid || account.status === "rejected") {
          await recordLoginFailure(valkey, keys, ip, username);
          return status(401, { error: "invalid_credentials" as const });
        }

        await clearLoginFailures(valkey, keys, username);
        await startSession(cookie, account.id);
        return { id: account.id, username: account.username, role: account.role, status: account.status };
      },
      { body: t.Object({ username: t.String(), password: t.String() }) },
    )
    .post(
      "/auth/signup",
      async ({ body, request, cookie, status }) => {
        if (!(await allowSignup(valkey, keys, clientIp(request)))) return status(429, { error: "too_many_attempts" as const });
        const input = parseSignupInput(body);
        if (!input.ok) return status(400, { error: input.error.kind });
        const account = await createPendingPlayer(db, input.value);
        if (!account) return status(409, { error: "username_taken" as const });
        await startSession(cookie, account.id);
        return { id: account.id, username: account.username, role: account.role, status: account.status };
      },
      { body: t.Object({ username: t.String(), password: t.String() }) },
    )
    .post(
      "/auth/logout",
      async ({ sessionId, cookie }) => {
        await destroySession(valkey, keys, sessionId);
        cookie[SESSION_COOKIE]!.remove();
        return { ok: true as const };
      },
      { auth: true },
    )
    .get(
      "/me",
      async ({ account }) => ({
        id: account.id,
        username: account.username,
        role: account.role,
        status: account.status,
        /** The admin's Reason for a frozen account (null otherwise). */
        reason: await statusReason(db, account),
      }),
      { auth: true },
    )
    .use(adminAccounts(deps, currentSession))
    .use(transfers(deps, currentSession))
    .use(liveRoutes(deps, currentSession))
    .use(adminChips(deps, currentSession))
    .use(dailyReward(deps, currentSession))
    .use(loanRoutes(deps, currentSession))
    .use(paymentRequestRoutes(deps, currentSession))
    .use(challengeRoutes(deps, currentSession))
    .use(leaderboardRoutes(deps, currentSession))
    .get("/admin/signups", () => listPendingSignups(db), { admin: true })
    .post("/admin/signups/:id/approve", async ({ params, body, account, status }) => {
      const r = await decideSignupRoute("approve", params.id, body.reason, account.id);
      return r.ok ? r.value : status(r.code, { error: r.error });
    }, {
      admin: true,
      body: t.Object({ reason: t.String() }),
    })
    .post("/admin/signups/:id/reject", async ({ params, body, account, status }) => {
      const r = await decideSignupRoute("reject", params.id, body.reason, account.id);
      return r.ok ? r.value : status(r.code, { error: r.error });
    }, {
      admin: true,
      body: t.Object({ reason: t.String() }),
    })
    .get(
      "/audit",
      async ({ query, status }) => {
        if (query.kind !== undefined && !isAuditKind(query.kind)) return status(400, { error: "unknown_kind" as const });
        if (query.season !== undefined && !UUID.test(query.season)) return status(400, { error: "invalid_season" as const });
        return listAuditEvents(db, {
          limit: Math.min(query.limit ?? 50, 100),
          ...(query.player ? { player: normalizeUsername(query.player) } : {}),
          ...(query.kind !== undefined && isAuditKind(query.kind) ? { kind: query.kind } : {}),
          ...(query.season ? { seasonId: query.season } : {}),
          ...(query.before !== undefined ? { before: query.before } : {}),
        });
      },
      {
        member: true,
        query: t.Object({
          player: t.Optional(t.String()),
          kind: t.Optional(t.String()),
          season: t.Optional(t.String()),
          before: t.Optional(t.Numeric({ minimum: 1 })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
        }),
      },
    )
    /** The signed-in Player's Balance and the current Season. An Admin has no Balance (`balance: null`). */
    .get(
      "/ledger/balance",
      async ({ account }) => {
        const season = await currentSeason(db);
        return {
          balance: account.role === "player" ? await getBalance(db, account.id) : null,
          season: season ? toSeasonView(season) : null,
        };
      },
      { member: true },
    )
    /** Every Entry on the Player's account, newest first, with the running Balance. */
    .get(
      "/ledger/history",
      async ({ account, query, status }) => {
        if (account.role !== "player") return status(403, { error: "no_balance" as const });
        return listHistory(db, account.id, {
          limit: Math.min(query.limit ?? 30, 100),
          ...(query.before !== undefined ? { before: query.before } : {}),
        });
      },
      {
        member: true,
        query: t.Object({ before: t.Optional(t.Numeric({ minimum: 1 })), limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })) }),
      },
    )
    .get("/seasons", async () => ({ seasons: await listSeasons(db) }), { member: true })
    .get(
      "/seasons/current",
      async () => {
        const season = await currentSeason(db);
        return { season: season ? toSeasonView(season) : null };
      },
      { member: true },
    )
    /** Final standings of a Season (404 for an unknown id). */
    .get(
      "/seasons/:id/standings",
      async ({ params, status }) => {
        const archive = UUID.test(params.id) ? await getSeasonStandings(db, params.id) : null;
        return archive ?? status(404, { error: "not_found" as const });
      },
      { member: true },
    )
    /** End the current Season (one database transaction; see `endSeason`). */
    .post(
      "/admin/seasons/end",
      async ({ account, body, status }) => {
        const ended = await endSeason(db, { adminId: account.id, reason: body.reason, now: (deps.now ?? systemClock)() });
        if (ended.ok) return ended.value;
        switch (ended.error.kind) {
          case "no_active_season":
            return status(409, { error: "no_active_season" as const });
          case "open_challenges":
            return status(409, { error: "open_challenges" as const });
          default:
            return status(400, { error: "reason_required" as const });
        }
      },
      { admin: true, body: t.Object({ reason: t.String() }) },
    )
    .post(
      "/admin/seasons/start",
      async ({ account, body, status }) => {
        const started = await startSeason(db, {
          adminId: account.id,
          reason: body.reason,
          ...(body.startingBalance !== undefined ? { startingBalance: body.startingBalance } : {}),
        });
        if (started.ok) return { season: started.value.season, minted: started.value.minted };
        return started.error.kind === "season_already_active"
          ? status(409, { error: "season_already_active" as const })
          : status(400, { error: started.error.kind });
      },
      { admin: true, body: t.Object({ reason: t.String(), startingBalance: t.Optional(t.Number()) }) },
    );
};

export type App = ReturnType<typeof createApi>;

/** The deployable app: the API plus (optionally) the SPA. Tests and `main.ts` use this. */
export const createApp = (deps: Deps) => {
  const root = new Elysia().use(createApi(deps));
  const webDist = deps.webDist;
  return webDist ? root.get("/*", ({ request }) => serveSpa(webDist, request)) : root;
};
