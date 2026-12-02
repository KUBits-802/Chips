import { Elysia, t } from "elysia";
import { findAccountById } from "./accounts.ts";
import type { Deps } from "./app.ts";
import { getBalance, listHistory } from "./ledger.ts";
import { startSeason } from "./season-start.ts";
import { currentSeason, listSeasons, toSeasonView } from "./seasons.ts";
import { lookupSession } from "./sessions.ts";

const SESSION_COOKIE = "sid";

/** Balance, history and Seasons. Mounted once in `createApi`; has its own guards so `app.ts` stays untouched. */
export const ledgerRoutes = ({ db, valkey, keys }: Deps) => {
  const sessionAccount = async (cookie: Record<string, { value?: unknown }>) => {
    const sessionId = cookie[SESSION_COOKIE]?.value;
    const accountId = typeof sessionId === "string" ? await lookupSession(valkey, keys, sessionId) : null;
    return accountId ? ((await findAccountById(db, accountId)) ?? null) : null;
  };

  const members = new Elysia()
    .resolve(async ({ cookie, status }) => {
      const account = await sessionAccount(cookie);
      if (!account || account.status === "rejected") return status(401, { error: "unauthenticated" as const });
      if (account.status === "pending") return status(403, { error: "not_approved" as const });
      return { account };
    })
    /** The signed-in Player's Balance and the current Season. An Admin has no Balance (`balance: null`). */
    .get("/ledger/balance", async ({ account }) => {
      const season = await currentSeason(db);
      return {
        balance: account.role === "player" ? await getBalance(db, account.id) : null,
        season: season ? toSeasonView(season) : null,
      };
    })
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
      { query: t.Object({ before: t.Optional(t.Numeric({ minimum: 1 })), limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })) }) },
    )
    .get("/seasons", async () => ({ seasons: await listSeasons(db) }))
    .get("/seasons/current", async () => {
      const season = await currentSeason(db);
      return { season: season ? toSeasonView(season) : null };
    });

  const admins = new Elysia()
    .resolve(async ({ cookie, status }) => {
      const account = await sessionAccount(cookie);
      if (!account || account.status === "rejected") return status(401, { error: "unauthenticated" as const });
      if (account.role !== "admin" || account.status !== "active") return status(403, { error: "forbidden" as const });
      return { account };
    })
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
      { body: t.Object({ reason: t.String(), startingBalance: t.Optional(t.Number()) }) },
    );

  return new Elysia().use(members).use(admins);
};
