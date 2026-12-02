import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.3.${Math.floor(++n / 250)}.${n % 250}`;

beforeAll(async () => {
  env = await createTestEnv();
  adminCookie = await env.loginAsAdmin();
});
afterAll(() => env.dispose());

const PASSWORD = "a decent password";

const signup = (username: string, password = PASSWORD, ip = nextIp()) =>
  env.request("/api/auth/signup", { json: { username, password }, ip });

/** Sign up and return the new account id (from the admin's pending list). */
const signupPending = async (username: string): Promise<string> => {
  expect((await signup(username)).status).toBe(200);
  const list = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as {
    id: string;
    username: string;
  }[];
  return list.find((s) => s.username === username)!.id;
};

const decide = (id: string, decision: "approve" | "reject", reason: string) =>
  env.request(`/api/admin/signups/${id}/${decision}`, { json: { reason }, cookie: adminCookie });

type AuditEvent = {
  id: number;
  kind: string;
  actor: { username: string } | null;
  subject: { username: string } | null;
  reason: string | null;
  payload: Record<string, unknown>;
  at: string;
};
const auditLog = async (cookie: string, query = ""): Promise<{ events: AuditEvent[]; nextBefore: number | null }> => {
  const response = await env.request(`/api/audit${query}`, { cookie });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ events: AuditEvent[]; nextBefore: number | null }>;
};

describe("signup", () => {
  test("creates a pending player who is signed in and sees the pending status", async () => {
    const response = await signup("Alice");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ username: "alice", role: "player", status: "pending" });
    const cookie = response.headers.getSetCookie().find((c) => c.startsWith("sid="))!.split(";")[0]!;
    const me = await env.request("/api/me", { cookie });
    expect(await me.json()).toMatchObject({ username: "alice", status: "pending" });
  });

  test("a duplicate username is refused, whatever the letter case", async () => {
    await signup("dupe");
    const again = await signup("DUPE");
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "username_taken" });
  });

  test("an admin's username is taken too", async () => {
    expect((await signup(env.admin.username)).status).toBe(409);
  });

  test("invalid usernames and short passwords are refused with a domain error", async () => {
    const short = await signup("ab");
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: "username_too_short" });
    expect(await (await signup("has space")).json()).toEqual({ error: "username_invalid" });
    expect(await (await signup("shortpw", "1234567")).json()).toEqual({ error: "password_too_short" });
  });

  test("is rate-limited per client address", async () => {
    const ip = "10.99.0.1";
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await signup(`flood${i}`, PASSWORD, ip)).status);
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses.slice(5)).toEqual([429, 429]);
    // Another address is unaffected.
    expect((await signup("flood-other")).status).toBe(200);
  });
});

describe("a pending player", () => {
  test("can log in but is refused every approved-only page", async () => {
    await signup("pendingpat");
    const { response, cookie } = await env.login("pendingpat", PASSWORD, nextIp());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "pending" });
    const audit = await env.request("/api/audit", { cookie: cookie! });
    expect(audit.status).toBe(403);
    expect(await audit.json()).toEqual({ error: "not_approved" });
    expect((await env.request("/api/admin/signups", { cookie: cookie! })).status).toBe(403);
  });
});

describe("admin signups", () => {
  test("lists pending signups, oldest first, and only to admins", async () => {
    const a = await signupPending("queue_a");
    const b = await signupPending("queue_b");
    const list = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as {
      id: string;
      username: string;
    }[];
    const ids = list.map((s) => s.id);
    expect(ids.indexOf(a)).toBeLessThan(ids.indexOf(b));
    expect(list.every((s) => !("passwordHash" in s))).toBe(true);

    const { cookie } = await env.login("queue_a", PASSWORD, nextIp());
    expect((await env.request("/api/admin/signups", { cookie: cookie! })).status).toBe(403);
    expect((await env.request("/api/admin/signups")).status).toBe(401);
  });

  test("approval makes the player active, can play, and leaves the pending list", async () => {
    const id = await signupPending("approved_ann");
    const response = await decide(id, "approve", "my friend from work");
    expect(response.status).toBe(200);

    const { response: loginResponse, cookie } = await env.login("approved_ann", PASSWORD, nextIp());
    expect(await loginResponse.json()).toMatchObject({ status: "active" });
    expect((await env.request("/api/audit", { cookie: cookie! })).status).toBe(200);

    const list = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as { id: string }[];
    expect(list.map((s) => s.id)).not.toContain(id);
  });

  test("an empty reason is refused and the signup stays pending", async () => {
    const id = await signupPending("needs_reason");
    const response = await decide(id, "approve", "   ");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "reason_required" });
    expect(await (await decide(id, "reject", "")).json()).toEqual({ error: "reason_required" });
    const list = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as { id: string }[];
    expect(list.map((s) => s.id)).toContain(id);
  });

  test("a rejected player cannot log in, even with a live session", async () => {
    const response = await signup("rejected_ray");
    const liveCookie = response.headers.getSetCookie().find((c) => c.startsWith("sid="))!.split(";")[0]!;
    const list = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as {
      id: string;
      username: string;
    }[];
    const id = list.find((s) => s.username === "rejected_ray")!.id;
    expect((await decide(id, "reject", "not in our group")).status).toBe(200);

    const { response: loginResponse, cookie } = await env.login("rejected_ray", PASSWORD, nextIp());
    expect(loginResponse.status).toBe(401);
    expect(cookie).toBeNull();
    expect((await env.request("/api/me", { cookie: liveCookie })).status).toBe(401);
    expect((await env.request("/api/audit", { cookie: liveCookie })).status).toBe(401);
  });

  test("a signup can be decided only once, and unknown ids are 404", async () => {
    const id = await signupPending("decided_once");
    expect((await decide(id, "approve", "ok")).status).toBe(200);
    const again = await decide(id, "reject", "changed my mind");
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "not_pending" });
    expect((await decide(crypto.randomUUID(), "approve", "ok")).status).toBe(404);
    expect((await decide("not-a-uuid", "approve", "ok")).status).toBe(404);
  });

  test("non-admins cannot approve", async () => {
    const id = await signupPending("victim");
    await signup("sneaky");
    const { cookie } = await env.login("sneaky", PASSWORD, nextIp());
    const response = await env.request(`/api/admin/signups/${id}/approve`, { json: { reason: "me" }, cookie: cookie! });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
  });

  test("an approved player is not an admin", async () => {
    const id = await signupPending("plainplayer");
    await decide(id, "approve", "ok");
    const { cookie } = await env.login("plainplayer", PASSWORD, nextIp());
    expect((await env.request("/api/admin/signups", { cookie: cookie! })).status).toBe(403);
  });
});

describe("audit log", () => {
  test("signup, approval and rejection each leave an event with actor, kind, subject, reason and time", async () => {
    const approvedId = await signupPending("trail_ok");
    const rejectedId = await signupPending("trail_no");
    await decide(approvedId, "approve", "welcome aboard");
    await decide(rejectedId, "reject", "stranger");

    const { events } = await auditLog(adminCookie, "?player=trail_ok");
    expect(events.map((e) => e.kind)).toEqual(["account.approved", "account.signed_up"]);
    const [approval, signedUp] = events as [AuditEvent, AuditEvent];
    expect(signedUp.actor?.username).toBe("trail_ok");
    expect(signedUp.subject?.username).toBe("trail_ok");
    expect(approval.actor?.username).toBe("admin");
    expect(approval.subject?.username).toBe("trail_ok");
    expect(approval.reason).toBe("welcome aboard");
    expect(Number.isNaN(Date.parse(approval.at))).toBe(false);

    const rejected = (await auditLog(adminCookie, "?player=trail_no")).events;
    expect(rejected[0]).toMatchObject({ kind: "account.rejected", reason: "stranger" });
  });

  test("a refused decision leaves no event", async () => {
    const id = await signupPending("trail_none");
    await decide(id, "approve", "");
    const { events } = await auditLog(adminCookie, "?player=trail_none");
    expect(events.map((e) => e.kind)).toEqual(["account.signed_up"]);
  });

  test("an approved player can read it, newest first, and filter by player and action type", async () => {
    const id = await signupPending("reader");
    await decide(id, "approve", "ok");
    const { cookie } = await env.login("reader", PASSWORD, nextIp());

    const all = await auditLog(cookie!);
    const ids = all.events.map((e) => e.id);
    expect(ids).toEqual([...ids].sort((x, y) => y - x));

    const approvals = await auditLog(cookie!, "?kind=account.approved");
    expect(approvals.events.length).toBeGreaterThan(0);
    expect(approvals.events.every((e) => e.kind === "account.approved")).toBe(true);

    const mine = await auditLog(cookie!, "?player=READER");
    expect(mine.events.map((e) => e.kind)).toEqual(["account.approved", "account.signed_up"]);

    const none = await auditLog(cookie!, "?player=reader&kind=account.rejected");
    expect(none.events).toEqual([]);
    expect((await env.request("/api/audit?kind=not.a_kind", { cookie: cookie! })).status).toBe(400);
  });

  test("pages with a cursor and filters by season", async () => {
    const first = await auditLog(adminCookie, "?limit=2");
    expect(first.events).toHaveLength(2);
    expect(first.nextBefore).toBe(first.events[1]!.id);
    const second = await auditLog(adminCookie, `?limit=2&before=${first.nextBefore}`);
    expect(second.events[0]!.id).toBeLessThan(first.events[1]!.id);
    // No seasons exist yet, so no event belongs to one.
    expect((await auditLog(adminCookie, `?season=${crypto.randomUUID()}`)).events).toEqual([]);
  });

  test("requires a session", async () => {
    expect((await env.request("/api/audit")).status).toBe(401);
  });

  test("is append-only: no route edits or deletes an event", async () => {
    const { events } = await auditLog(adminCookie, "?limit=1");
    const id = events[0]!.id;
    for (const method of ["PUT", "PATCH", "DELETE", "POST"]) {
      const response = await env.request(`/api/audit/${id}`, { method, json: { reason: "tamper" }, cookie: adminCookie });
      expect(response.status).toBe(404);
    }
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect((await env.request("/api/audit", { method, json: {}, cookie: adminCookie })).status).toBe(404);
    }
    const after = await auditLog(adminCookie, "?limit=1");
    expect(after.events[0]).toEqual(events[0]!);
  });

  test("is append-only at the database too: updates and deletes are rejected", async () => {
    await signup("trigger_target");
    for (const statement of [`UPDATE audit_events SET reason = 'x'`, `DELETE FROM audit_events`, `TRUNCATE audit_events`]) {
      await expect((async () => env.db.$client.unsafe(statement))()).rejects.toThrow(/append-only/);
    }
  });

  test("survives a restart", async () => {
    const before = await auditLog(adminCookie);
    await env.restart();
    adminCookie = await env.loginAsAdmin();
    const after = await auditLog(adminCookie);
    expect(after.events).toEqual(before.events);
  });
});
