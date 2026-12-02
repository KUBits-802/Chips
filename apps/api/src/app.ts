import { Elysia, t } from "elysia";
import { parseLoginInput } from "@chips/core";
import { findAccountById, findAccountByUsername } from "./accounts.ts";
import type { Db } from "./db/client.ts";
import { checkLogin, clearLoginFailures, recordLoginFailure } from "./rate-limit.ts";
import { createSession, destroySession, lookupSession, SESSION_TTL_SECONDS } from "./sessions.ts";
import { serveSpa } from "./static.ts";
import type { Keys, Valkey } from "./valkey.ts";

export type Deps = {
  readonly db: Db;
  readonly valkey: Valkey;
  readonly keys: Keys;
  readonly cookieSecure: boolean;
  /** When set, non-/api requests serve the built SPA from this directory. */
  readonly webDist?: string;
};

const SESSION_COOKIE = "sid";

// Verifying against this when the username is unknown keeps timing similar.
const DUMMY_HASH = await Bun.password.hash("not-a-real-password");

const clientIp = (request: Request): string =>
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

/** The typed API surface. Eden Treaty's `App` type comes from this, not from `createApp`. */
export const createApi = (deps: Deps) => {
  const { db, valkey, keys } = deps;

  return new Elysia({ prefix: "/api" })
    .macro({
      /** Routes declared with `{ auth: true }` get `account` and `sessionId`, or a 401. */
      auth: {
        async resolve({ cookie, status }) {
          const sessionId = cookie[SESSION_COOKIE]?.value;
          const accountId = typeof sessionId === "string" ? await lookupSession(valkey, keys, sessionId) : null;
          const account = accountId ? await findAccountById(db, accountId) : undefined;
          if (!sessionId || !account) return status(401, { error: "unauthenticated" as const });
          return { account, sessionId: sessionId as string };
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
        const sessionId = await createSession(valkey, keys, account.id);
        cookie[SESSION_COOKIE]!.set({
          value: sessionId,
          httpOnly: true,
          sameSite: "lax",
          secure: deps.cookieSecure,
          path: "/",
          maxAge: SESSION_TTL_SECONDS,
        });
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
      ({ account }) => ({
        id: account.id,
        username: account.username,
        role: account.role,
        status: account.status,
      }),
      { auth: true },
    );
};

export type App = ReturnType<typeof createApi>;

/** The deployable app: the API plus (optionally) the SPA. Tests and `main.ts` use this. */
export const createApp = (deps: Deps) => {
  const root = new Elysia().use(createApi(deps));
  const webDist = deps.webDist;
  return webDist ? root.get("/*", ({ request }) => serveSpa(webDist, request)) : root;
};
