import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let dist: string;

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "chips-spa-"));
  await mkdir(join(dist, "_app"));
  await writeFile(join(dist, "index.html"), "<html>spa shell</html>");
  await writeFile(join(dist, "_app", "app.js"), "console.log(1)");
  env = await createTestEnv({ webDist: dist });
});
afterAll(async () => {
  await env.dispose();
  await rm(dist, { recursive: true });
});

test("the root and client-side routes serve the SPA shell", async () => {
  for (const path of ["/", "/login"]) {
    const res = await env.request(path);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("spa shell");
  }
});

test("built assets are served as files", async () => {
  expect(await (await env.request("/_app/app.js")).text()).toBe("console.log(1)");
});

test("unknown API paths are 404 JSON, not the SPA shell", async () => {
  const res = await env.request("/api/nope");
  expect(res.status).toBe(404);
});

test("path traversal does not escape the web root", async () => {
  const res = await env.request("/..%2f..%2fpackage.json");
  expect(await res.text()).not.toContain("workspaces");
});
