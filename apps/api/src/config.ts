import { err, ok, type Result } from "@chips/core";

export type Config = {
  readonly databaseUrl: string;
  readonly valkeyUrl: string;
  readonly adminUsername: string;
  readonly adminPassword: string;
  readonly port: number;
  /** Directory holding the built SPA (apps/web/build). */
  readonly webDist: string;
  /** Set true behind TLS so the session cookie is only sent over https. */
  readonly cookieSecure: boolean;
};

const DEFAULT_WEB_DIST = new URL("../../web/build", import.meta.url).pathname;

/** The one place environment variables are read. Everything else takes `Config`. */
export const loadConfig = (env: Record<string, string | undefined>): Result<Config, readonly string[]> => {
  const required = ["DATABASE_URL", "VALKEY_URL", "ADMIN_USERNAME", "ADMIN_PASSWORD"] as const;
  const missing = required.filter((k) => !env[k]);
  if (missing.length > 0) return err(missing.map((k) => `${k} is required`));
  return ok({
    databaseUrl: env.DATABASE_URL!,
    valkeyUrl: env.VALKEY_URL!,
    adminUsername: env.ADMIN_USERNAME!,
    adminPassword: env.ADMIN_PASSWORD!,
    port: Number(env.PORT ?? 3000),
    webDist: env.WEB_DIST ?? DEFAULT_WEB_DIST,
    cookieSecure: env.COOKIE_SECURE === "true",
  });
};
