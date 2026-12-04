import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { connectDb } from "./db/client.ts";
import { prepareDatabase } from "./startup.ts";
import { connectValkey, keysWithPrefix } from "./valkey.ts";

const config = loadConfig(process.env);
if (!config.ok) {
  console.error(config.error.join("\n"));
  process.exit(1);
}
const c = config.value;

const { db } = connectDb(c.databaseUrl);
const bootstrap = await prepareDatabase(db, { username: c.adminUsername, password: c.adminPassword });
console.log(`migrations applied, bootstrap admin: ${bootstrap}`);

const app = createApp({
  db,
  valkey: connectValkey(c.valkeyUrl),
  keys: keysWithPrefix(""),
  valkeyUrl: c.valkeyUrl,
  cookieSecure: c.cookieSecure,
  webDist: c.webDist,
}).listen(c.port);

console.log(`chips api listening on :${app.server?.port}`);

for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
