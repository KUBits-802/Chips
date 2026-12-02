import postgres from "postgres";
import { createApp } from "../src/app.ts";
import { connectDb, type Db } from "../src/db/client.ts";
import { accounts } from "../src/db/schema.ts";
import { normalizeUsername } from "@chips/core";
import { prepareDatabase } from "../src/startup.ts";
import { connectValkey, keysWithPrefix, type Valkey } from "../src/valkey.ts";

/**
 * Integration harness. Each `createTestEnv()` call gets
 *   - its own throwaway Postgres database (chips_test_<random>), migrated and bootstrapped
 *   - its own Valkey key prefix (test:<random>:)
 * so any number of test files, runs and implementers can use the shared dev
 * Postgres and Valkey in parallel. `dispose()` drops the database and deletes the keys.
 * Call it in `afterAll`. If a run is killed, leftovers are harmless; see notes for cleanup.
 */

const DEV_DATABASE_URL = "postgres://chips:chips@127.0.0.1:5432/chips";
const DEV_VALKEY_URL = "redis://127.0.0.1:6379";

const baseUrls = () => ({
  databaseUrl: process.env.DATABASE_URL ?? DEV_DATABASE_URL,
  valkeyUrl: process.env.VALKEY_URL ?? DEV_VALKEY_URL,
});

const randomId = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 16);

export type TestAdmin = { readonly username: string; readonly password: string };

export type RequestOptions = {
  readonly method?: string;
  /** JSON body. */
  readonly json?: unknown;
  /** Raw `Cookie` header, e.g. from `login().cookie`. */
  readonly cookie?: string;
  /** Client address as the reverse proxy would send it (x-forwarded-for). */
  readonly ip?: string;
};

export type TestEnv = {
  readonly db: Db;
  readonly valkey: Valkey;
  readonly admin: TestAdmin;
  /** Drive the app through `app.handle(Request)`; path like "/api/me". */
  readonly request: (path: string, options?: RequestOptions) => Promise<Response>;
  /** POST /api/auth/login. `cookie` is the `sid=...` pair to pass to later requests, or null when none was set. */
  readonly login: (
    username: string,
    password: string,
    ip?: string,
  ) => Promise<{ readonly response: Response; readonly cookie: string | null }>;
  /** Log in as the bootstrap admin. Throws if it fails (setup, not behavior under test). */
  readonly loginAsAdmin: () => Promise<string>;
  /** Insert an account directly (test setup only). Password is hashed. */
  readonly seedAccount: (a: {
    username: string;
    password: string;
    role: "player" | "admin";
    status: "pending" | "active" | "rejected" | "frozen";
  }) => Promise<void>;
  /** Simulate an app restart: new app, new Postgres and Valkey connections, same database and keys. */
  readonly restart: (options?: { admin?: TestAdmin }) => Promise<void>;
  readonly dispose: () => Promise<void>;
};

export type TestEnvOptions = {
  readonly admin?: TestAdmin;
  /** Serve the SPA from this directory (default: API only). */
  readonly webDist?: string;
  /** The app clock (default: system time). */
  readonly now?: () => Date;
};

export const createTestEnv = async (options: TestEnvOptions = {}): Promise<TestEnv> => {
  const { databaseUrl, valkeyUrl } = baseUrls();
  const id = randomId();
  const dbName = `chips_test_${id}`;
  const prefix = `test:${id}:`;
  const admin = options.admin ?? { username: "admin", password: "correct horse battery staple" };

  const url = new URL(databaseUrl);
  url.pathname = `/${dbName}`;
  const testDatabaseUrl = url.toString();

  // CREATE DATABASE from template0: nobody connects to it, so parallel creates never collide.
  const maintenance = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  await maintenance.unsafe(`CREATE DATABASE "${dbName}" TEMPLATE template0 ENCODING 'UTF8'`);

  let handle = connectDb(testDatabaseUrl);
  let valkey = connectValkey(valkeyUrl);
  let app: ReturnType<typeof createApp>;

  const boot = async (a: TestAdmin) => {
    await prepareDatabase(handle.db, a);
    app = createApp({
      db: handle.db,
      valkey,
      keys: keysWithPrefix(prefix),
      cookieSecure: false,
      ...(options.webDist ? { webDist: options.webDist } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
  };
  await boot(admin);

  const request: TestEnv["request"] = (path, o = {}) => {
    const headers = new Headers({ "x-forwarded-for": o.ip ?? "10.0.0.1" });
    if (o.json !== undefined) headers.set("content-type", "application/json");
    if (o.cookie) headers.set("cookie", o.cookie);
    return app.handle(
      new Request(`http://localhost${path}`, {
        method: o.method ?? (o.json !== undefined ? "POST" : "GET"),
        headers,
        ...(o.json !== undefined ? { body: JSON.stringify(o.json) } : {}),
      }),
    );
  };

  const login: TestEnv["login"] = async (username, password, ip) => {
    const response = await request("/api/auth/login", { json: { username, password }, ...(ip ? { ip } : {}) });
    const setCookie = response.headers.getSetCookie().find((c) => c.startsWith("sid="));
    return { response, cookie: setCookie ? (setCookie.split(";")[0] ?? null) : null };
  };

  const dispose = async () => {
    // Delete only this run's keys.
    let cursor = "0";
    do {
      const [next, keys] = (await valkey.send("SCAN", [cursor, "MATCH", `${prefix}*`, "COUNT", "200"])) as [
        string,
        string[],
      ];
      cursor = next;
      if (keys.length > 0) await valkey.send("DEL", keys);
    } while (cursor !== "0");
    valkey.close();
    await handle.close();
    await maintenance.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await maintenance.end();
  };

  return {
    get db() {
      return handle.db;
    },
    get valkey() {
      return valkey;
    },
    admin,
    request,
    login,
    loginAsAdmin: async () => {
      const { cookie } = await login(admin.username, admin.password);
      if (!cookie) throw new Error("bootstrap admin could not log in");
      return cookie;
    },
    seedAccount: async (a) => {
      await handle.db.insert(accounts).values({
        username: normalizeUsername(a.username),
        passwordHash: await Bun.password.hash(a.password),
        role: a.role,
        status: a.status,
      });
    },
    restart: async (o) => {
      valkey.close();
      await handle.close();
      handle = connectDb(testDatabaseUrl);
      valkey = connectValkey(valkeyUrl);
      await boot(o?.admin ?? admin);
    },
    dispose,
  };
};
