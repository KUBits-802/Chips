import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.4.${Math.floor(++n / 250)}.${n % 250}`;
const PW = "a decent password";

beforeAll(async () => {
  env = await createTestEnv();
  adminCookie = await env.loginAsAdmin();
});
afterAll(() => env.dispose());

/** Seed an account and sign in. Returns its id and session cookie. */
const player = async (username: string, status: "active" | "pending" | "frozen" = "active") => {
  await env.seedAccount({ username, password: PW, role: "player", status });
  const { cookie } = await env.login(username, PW, nextIp());
  const profile = (await (await env.request("/api/me", { cookie: cookie! })).json()) as { id: string };
  return { id: profile.id, cookie: cookie!, username };
};

const post = (path: string, json: unknown, cookie = adminCookie) => env.request(path, { json, cookie });
const me = (cookie: string) => env.request("/api/me", { cookie });

type AuditEvent = {
  kind: string;
  actor: { username: string } | null;
  subject: { username: string } | null;
  reason: string | null;
  payload: Record<string, unknown>;
};
const auditFor = async (kind: string, username: string): Promise<AuditEvent[]> => {
  const r = await env.request(`/api/audit?kind=${kind}&player=${username}`, { cookie: adminCookie });
  return ((await r.json()) as { events: AuditEvent[] }).events;
};

describe("access", () => {
  test("every admin endpoint refuses non-admins with 403 and anonymous callers with 401", async () => {
    const p = await player("plain_player");
    const pending = await player("pending_one", "pending");
    const target = await player("target_one");
    const endpoints: [string, unknown?][] = [
      ["/api/admin/accounts"],
      [`/api/admin/accounts/${target.id}/freeze`, { reason: "x" }],
      [`/api/admin/accounts/${target.id}/unfreeze`, { reason: "x" }],
      [`/api/admin/accounts/${target.id}/reset-password`, { reason: "x", password: "new password 1" }],
      ["/api/admin/admins", { username: "sneaky", password: PW, reason: "x" }],
    ];
    for (const [path, json] of endpoints) {
      for (const who of [p.cookie, pending.cookie]) {
        const r = await env.request(path, { cookie: who, ...(json ? { json } : {}) });
        expect(r.status).toBe(403);
      }
      expect((await env.request(path, json ? { json } : {})).status).toBe(401);
    }
    expect((await auditFor("account.frozen", "target_one")).length).toBe(0);
    expect((await env.login("sneaky", PW, nextIp())).response.status).toBe(401);
  });
});

describe("freeze and unfreeze", () => {
  test("a reason is required", async () => {
    const t = await player("needs_reason");
    for (const reason of ["", "   "]) {
      const r = await post(`/api/admin/accounts/${t.id}/freeze`, { reason });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "reason_required" });
    }
    expect(await (await me(t.cookie)).json()).toMatchObject({ status: "active" });
  });

  test("a frozen player can still log in, sees the status and the admin's reason, and unfreezing restores them", async () => {
    const t = await player("freezeme");
    const r = await post(`/api/admin/accounts/${t.id}/freeze`, { reason: "  Cheated at poker  " });
    expect(r.status).toBe(200);

    const relogin = await env.login("freezeme", PW, nextIp());
    expect(relogin.response.status).toBe(200);
    expect(await (await me(relogin.cookie!)).json()).toMatchObject({ status: "frozen", reason: "Cheated at poker" });

    const u = await post(`/api/admin/accounts/${t.id}/unfreeze`, { reason: "Apologised" });
    expect(u.status).toBe(200);
    expect(await (await me(relogin.cookie!)).json()).toMatchObject({ status: "active", reason: null });

    const frozen = await auditFor("account.frozen", "freezeme");
    expect(frozen[0]).toMatchObject({
      actor: { username: "admin" },
      subject: { username: "freezeme" },
      reason: "Cheated at poker",
    });
    expect((await auditFor("account.unfrozen", "freezeme"))[0]).toMatchObject({ reason: "Apologised" });
  });

  test("the reason shown is the latest freeze reason", async () => {
    const t = await player("twice_frozen");
    await post(`/api/admin/accounts/${t.id}/freeze`, { reason: "first" });
    await post(`/api/admin/accounts/${t.id}/unfreeze`, { reason: "ok" });
    await post(`/api/admin/accounts/${t.id}/freeze`, { reason: "second" });
    expect(await (await me(t.cookie)).json()).toMatchObject({ reason: "second" });
  });

  test("freeze and unfreeze are refused when the status does not allow them, and write no event", async () => {
    const t = await player("state_checks");
    expect(await (await post(`/api/admin/accounts/${t.id}/unfreeze`, { reason: "x" })).json()).toEqual({
      error: "not_frozen",
    });
    await post(`/api/admin/accounts/${t.id}/freeze`, { reason: "x" });
    const again = await post(`/api/admin/accounts/${t.id}/freeze`, { reason: "x" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "not_active" });
    expect((await auditFor("account.frozen", "state_checks")).length).toBe(1);

    const pending = await player("still_pending", "pending");
    expect((await post(`/api/admin/accounts/${pending.id}/freeze`, { reason: "x" })).status).toBe(409);
  });

  test("admins cannot be frozen and unknown ids are 404", async () => {
    const adminId = ((await (await me(adminCookie)).json()) as { id: string }).id;
    expect((await post(`/api/admin/accounts/${adminId}/freeze`, { reason: "x" })).status).toBe(404);
    expect((await post(`/api/admin/accounts/not-a-uuid/freeze`, { reason: "x" })).status).toBe(404);
    expect((await post(`/api/admin/accounts/${crypto.randomUUID()}/freeze`, { reason: "x" })).status).toBe(404);
    expect(await (await me(adminCookie)).json()).toMatchObject({ status: "active" });
  });
});

describe("password reset", () => {
  test("the old password stops working, the new one works, and existing sessions are revoked", async () => {
    const t = await player("resetme");
    const second = await env.login("resetme", PW, nextIp());
    const bystander = await player("bystander");
    expect((await me(t.cookie)).status).toBe(200);

    const r = await post(`/api/admin/accounts/${t.id}/reset-password`, {
      reason: "Forgot it",
      password: "brand new pass",
    });
    expect(r.status).toBe(200);

    expect((await me(t.cookie)).status).toBe(401);
    expect((await me(second.cookie!)).status).toBe(401);
    expect((await me(bystander.cookie)).status).toBe(200);
    expect((await env.login("resetme", PW, nextIp())).response.status).toBe(401);
    const fresh = await env.login("resetme", "brand new pass", nextIp());
    expect(fresh.response.status).toBe(200);
    expect((await me(fresh.cookie!)).status).toBe(200);

    const events = await auditFor("account.password_reset", "resetme");
    expect(events[0]).toMatchObject({ reason: "Forgot it", actor: { username: "admin" } });
    expect(JSON.stringify(events[0])).not.toContain("brand new pass");
  });

  test("needs a reason and a valid new password, and changes nothing otherwise", async () => {
    const t = await player("reset_invalid");
    const noReason = await post(`/api/admin/accounts/${t.id}/reset-password`, { reason: " ", password: "brand new pass" });
    expect(noReason.status).toBe(400);
    expect(await noReason.json()).toEqual({ error: "reason_required" });
    const short = await post(`/api/admin/accounts/${t.id}/reset-password`, { reason: "r", password: "short" });
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: "password_too_short" });
    expect((await me(t.cookie)).status).toBe(200);
    expect((await env.login("reset_invalid", PW, nextIp())).response.status).toBe(200);
    expect((await auditFor("account.password_reset", "reset_invalid")).length).toBe(0);
  });

  test("works on a frozen player and keeps them frozen; admins and unknown ids are 404", async () => {
    const t = await player("frozen_reset");
    await post(`/api/admin/accounts/${t.id}/freeze`, { reason: "x" });
    const r = await post(`/api/admin/accounts/${t.id}/reset-password`, { reason: "r", password: "brand new pass" });
    expect(r.status).toBe(200);
    const login = await env.login("frozen_reset", "brand new pass", nextIp());
    expect(await (await me(login.cookie!)).json()).toMatchObject({ status: "frozen" });

    const adminId = ((await (await me(adminCookie)).json()) as { id: string }).id;
    const onAdmin = await post(`/api/admin/accounts/${adminId}/reset-password`, { reason: "r", password: "brand new pass" });
    expect(onAdmin.status).toBe(404);
    expect((await env.login(env.admin.username, env.admin.password, nextIp())).response.status).toBe(200);
  });
});

describe("create admin", () => {
  test("the new admin can log in, administers, and appears in the audit log", async () => {
    const r = await post("/api/admin/admins", { username: " Second_Admin ", password: PW, reason: "Co-organiser" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ username: "second_admin", role: "admin", status: "active" });

    const login = await env.login("second_admin", PW, nextIp());
    expect(login.response.status).toBe(200);
    const profile = (await (await me(login.cookie!)).json()) as Record<string, unknown>;
    expect(profile).toMatchObject({ role: "admin", status: "active" });
    expect(profile).not.toHaveProperty("balance");
    expect((await env.request("/api/admin/accounts", { cookie: login.cookie! })).status).toBe(200);

    const events = await auditFor("account.admin_created", "second_admin");
    expect(events[0]).toMatchObject({
      actor: { username: "admin" },
      subject: { username: "second_admin" },
      reason: "Co-organiser",
    });
    expect(JSON.stringify(events[0])).not.toContain(PW);
  });

  test("needs a reason, a free username and a valid password", async () => {
    const noReason = await post("/api/admin/admins", { username: "no_reason", password: PW, reason: "" });
    expect(noReason.status).toBe(400);
    expect(await noReason.json()).toEqual({ error: "reason_required" });
    const bad = await post("/api/admin/admins", { username: "bad name!", password: PW, reason: "r" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "username_invalid" });
    expect((await post("/api/admin/admins", { username: "x_admin", password: "short", reason: "r" })).status).toBe(400);
    await player("taken_name");
    const taken = await post("/api/admin/admins", { username: "TAKEN_name", password: PW, reason: "r" });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: "username_taken" });
    expect((await env.login("no_reason", PW, nextIp())).response.status).toBe(401);
    expect((await auditFor("account.admin_created", "taken_name")).length).toBe(0);
  });
});

describe("account list", () => {
  test("lists every account with role and status, never password hashes", async () => {
    await player("listed_one");
    const r = await env.request("/api/admin/accounts", { cookie: adminCookie });
    expect(r.status).toBe(200);
    const list = (await r.json()) as Record<string, unknown>[];
    expect(list.find((a) => a.username === "listed_one")).toMatchObject({ role: "player", status: "active" });
    expect(list.find((a) => a.username === "admin")).toMatchObject({ role: "admin" });
    expect(JSON.stringify(list)).not.toContain("passwordHash");
  });
});
