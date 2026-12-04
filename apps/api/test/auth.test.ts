import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(() => env.dispose());

describe("first admin bootstrap", () => {
  test("the admin from the environment can log in", async () => {
    const { response, cookie } = await env.login(env.admin.username, env.admin.password);
    expect(response.status).toBe(200);
    expect(cookie).not.toBeNull();
    expect(await response.json()).toMatchObject({ username: "admin", role: "admin" });
  });

  test("booting again creates no duplicate and does not overwrite the admin", async () => {
    await env.restart({ admin: { username: "admin", password: "a different password" } });
    expect((await env.login("admin", env.admin.password)).response.status).toBe(200);
    expect((await env.login("admin", "a different password", "10.0.0.2")).response.status).toBe(401);
    // A second admin name from the env must not appear either.
    await env.restart({ admin: { username: "root", password: "x" } });
    expect((await env.login("root", "x", "10.0.0.3")).response.status).toBe(401);
  });
});

describe("login and logout", () => {
  test("session cookie is httpOnly and opens the authenticated page data", async () => {
    const { response, cookie } = await env.login("Admin", env.admin.password, "10.0.1.1");
    expect(response.headers.getSetCookie().join(";").toLowerCase()).toContain("httponly");
    const me = await env.request("/api/me", { cookie: cookie! });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ username: "admin", role: "admin" });
  });

  test("a wrong password is refused and sets no session", async () => {
    const { response, cookie } = await env.login("admin", "nope", "10.0.1.2");
    expect(response.status).toBe(401);
    expect(cookie).toBeNull();
  });

  test("an unknown user is refused the same way", async () => {
    const { response } = await env.login("ghost", "nope", "10.0.1.3");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "invalid_credentials" });
  });

  test("without a session the authenticated route is refused", async () => {
    expect((await env.request("/api/me")).status).toBe(401);
    expect((await env.request("/api/me", { cookie: "sid=forged" })).status).toBe(401);
  });

  test("a rejected account cannot log in", async () => {
    await env.seedAccount({ username: "nobody", password: "pw", role: "player", status: "rejected" });
    expect((await env.login("nobody", "pw", "10.0.1.4")).response.status).toBe(401);
  });

  test("the session survives an app restart", async () => {
    const { cookie } = await env.login("admin", env.admin.password, "10.0.1.5");
    await env.restart();
    expect((await env.request("/api/me", { cookie: cookie! })).status).toBe(200);
  });

  test("logout ends the session for good", async () => {
    const { cookie } = await env.login("admin", env.admin.password, "10.0.1.6");
    expect((await env.request("/api/auth/logout", { method: "POST", cookie: cookie! })).status).toBe(200);
    expect((await env.request("/api/me", { cookie: cookie! })).status).toBe(401);
    await env.restart();
    expect((await env.request("/api/me", { cookie: cookie! })).status).toBe(401);
  });
});

describe("login rate limit", () => {
  test("repeated failures are throttled, even for the right password", async () => {
    await env.seedAccount({ username: "target", password: "pw", role: "player", status: "active" });
    const ip = "10.0.2.1";
    for (let i = 0; i < 5; i++) expect((await env.login("target", "bad", ip)).response.status).toBe(401);
    const throttled = await env.login("target", "pw", ip);
    expect(throttled.response.status).toBe(429);
    expect(throttled.cookie).toBeNull();
  });

  test("failures against one username throttle it from other addresses too", async () => {
    await env.seedAccount({ username: "victim", password: "pw", role: "player", status: "active" });
    for (let i = 0; i < 5; i++) await env.login("victim", "bad", `10.0.3.${i}`);
    expect((await env.login("victim", "pw", "10.0.3.99")).response.status).toBe(429);
  });

  test("throttling is scoped: other accounts from other addresses still log in", async () => {
    expect((await env.login("admin", env.admin.password, "10.0.4.1")).response.status).toBe(200);
  });
});
