import postgres from "postgres";
import type { LiveEvent } from "@chips/core";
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
  /** The Valkey key namespace of this run (`test:<random>:`): SCAN/DEL it to simulate a flush. */
  readonly prefix: string;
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
  /** Base URL of the running app (starts listening on a free port on first use), e.g. for a real browser. */
  readonly serverUrl: () => string;
  /** Open a WebSocket to the running app (the app starts listening on a free port on first use). */
  readonly openLive: (cookie?: string) => LiveClient;
  /** Simulate an app restart: new app, new Postgres and Valkey connections, same database and keys. */
  readonly restart: (options?: { admin?: TestAdmin }) => Promise<void>;
  readonly dispose: () => Promise<void>;
};

/** A WebSocket client on `/api/live`, collecting every event it receives. */
export type LiveClient = {
  readonly events: LiveEvent[];
  /** "open" once upgraded, "rejected" when the server refused the upgrade. */
  readonly ready: Promise<"open" | "rejected">;
  /** Resolves with the first event (already received or yet to come) matching `predicate`. Rejects after `ms`. */
  readonly waitFor: <T extends LiveEvent>(predicate: (e: LiveEvent) => e is T, ms?: number) => Promise<T>;
  readonly close: () => void;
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
  let listening = false;
  const clients = new Set<LiveClient>();

  const boot = async (a: TestAdmin) => {
    await prepareDatabase(handle.db, a);
    app = createApp({
      db: handle.db,
      valkey,
      keys: keysWithPrefix(prefix),
      valkeyUrl,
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

  const stopApp = async () => {
    for (const c of clients) c.close();
    clients.clear();
    if (listening) await app.stop();
    listening = false;
  };

  const serverUrl = (): string => {
    if (!listening) {
      app.listen(0);
      listening = true;
    }
    return `http://127.0.0.1:${app.server?.port}`;
  };

  const openLive: TestEnv["openLive"] = (cookie) => {
    const base = serverUrl().replace("http", "ws");
    const events: LiveEvent[] = [];
    const waiters = new Set<() => void>();
    const socket = new WebSocket(`${base}/api/live`, cookie ? { headers: { cookie } } : undefined);
    const ready = new Promise<"open" | "rejected">((resolve) => {
      socket.onopen = () => resolve("open");
      socket.onerror = () => resolve("rejected");
    });
    socket.onmessage = (m) => {
      events.push(JSON.parse(String(m.data)) as LiveEvent);
      for (const w of waiters) w();
    };
    const client: LiveClient = {
      events,
      ready,
      waitFor: <T extends LiveEvent>(predicate: (e: LiveEvent) => e is T, ms = 3000) =>
        new Promise<T>((resolve, reject) => {
          const check = () => {
            const hit = events.find(predicate);
            if (!hit) return false;
            waiters.delete(check);
            clearTimeout(timer);
            resolve(hit);
            return true;
          };
          const timer = setTimeout(() => {
            waiters.delete(check);
            reject(new Error(`no matching live event within ${ms}ms; got ${JSON.stringify(events)}`));
          }, ms);
          if (!check()) waiters.add(check);
        }),
      close: () => socket.close(),
    };
    clients.add(client);
    return client;
  };

  const dispose = async () => {
    await stopApp();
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
    prefix,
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
    serverUrl,
    openLive,
    restart: async (o) => {
      await stopApp();
      valkey.close();
      await handle.close();
      handle = connectDb(testDatabaseUrl);
      valkey = connectValkey(valkeyUrl);
      await boot(o?.admin ?? admin);
    },
    dispose,
  };
};
