import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { accounts } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.6.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";

type Player = { id: string; cookie: string; username: string };
const players: Record<string, Player> = {};

const idOf = async (username: string): Promise<string> => {
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return row!.id;
};

const seedPlayer = async (username: string, status: "active" | "pending" = "active"): Promise<Player> => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  return { id: await idOf(username), cookie: cookie!, username };
};

const send = (from: Player | string, json: Record<string, unknown>) =>
  env.request("/api/transfers", { json, cookie: typeof from === "string" ? from : from.cookie });

const balanceOf = async (who: Player): Promise<number> => {
  const response = await env.request("/api/ledger/balance", { cookie: who.cookie });
  return ((await response.json()) as { balance: number }).balance;
};

type Tip = { id: number; from: string; to: string; amount: number; message: string | null; at: string };
const tipFeed = async (cookie: string, query = ""): Promise<{ tips: Tip[]; nextBefore: number | null }> => {
  const response = await env.request(`/api/tips${query}`, { cookie });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ tips: Tip[]; nextBefore: number | null }>;
};

type AuditEvent = { kind: string; actor: { username: string } | null; subject: { username: string } | null; payload: Record<string, unknown> };
const auditKinds = async (kind: string): Promise<AuditEvent[]> => {
  const response = await env.request(`/api/audit?kind=${kind}&limit=100`, { cookie: adminCookie });
  return ((await response.json()) as { events: AuditEvent[] }).events;
};

beforeAll(async () => {
  env = await createTestEnv();
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave", "rich", "payee1", "payee2", "payee3"]) {
    players[name] = await seedPlayer(name);
  }
  players.pending = await seedPlayer("waiting", "pending");
  await env.seedAccount({ username: "boss", password: PASSWORD, role: "admin", status: "active" });
});
afterAll(() => env.dispose());

const p = (name: string): Player => players[name]!;

describe("before a season", () => {
  test("no chips move without an active season", async () => {
    const r = await send(p("alice"), { kind: "transfer", to: "bob", amount: 10 });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "no_active_season" });
  });

  test("a season starts", async () => {
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "test", startingBalance: 1000 }, cookie: adminCookie });
    expect(r.status).toBe(200);
    expect(await balanceOf(p("alice"))).toBe(1000);
  });
});

describe("sending", () => {
  test("moves chips, returns the new balance and writes one audit event", async () => {
    const r = await send(p("alice"), { kind: "transfer", to: " Bob ", amount: 250, note: "  lunch  " });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { balance: number; amount: number; to: string };
    expect(body).toMatchObject({ balance: 750, amount: 250, to: "bob" });
    expect(await balanceOf(p("alice"))).toBe(750);
    expect(await balanceOf(p("bob"))).toBe(1250);

    const events = await auditKinds("chips.transferred");
    const event = events.find((e) => e.payload.note === "lunch");
    expect(event).toMatchObject({ actor: { username: "alice" }, subject: { username: "bob" } });
    expect(event?.payload.transactionKind).toBe("transfer");
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("the receiver sees it in their history, with the note", async () => {
    const r = await env.request("/api/ledger/history", { cookie: p("bob").cookie });
    const { entries } = (await r.json()) as { entries: { kind: string; amount: number; note: string | null; counterparties: string[] }[] };
    expect(entries[0]).toMatchObject({ kind: "transfer", amount: 250, note: "lunch", counterparties: ["alice"] });
  });

  test("a whole balance can be sent", async () => {
    const r = await send(p("carol"), { kind: "transfer", to: "dave", amount: 1000 });
    expect(r.status).toBe(200);
    expect(await balanceOf(p("carol"))).toBe(0);
    expect(await balanceOf(p("dave"))).toBe(2000);
    // Put it back so later tests keep known balances.
    expect((await send(p("dave"), { kind: "transfer", to: "carol", amount: 1000 })).status).toBe(200);
  });
});

describe("refused transfers write nothing", () => {
  const refused = async (from: Player, json: Record<string, unknown>, code: number, error: string) => {
    const before = [await balanceOf(from), (await auditKinds("chips.transferred")).length];
    const r = await send(from, json);
    expect(r.status).toBe(code);
    expect(await r.json()).toEqual({ error });
    expect([await balanceOf(from), (await auditKinds("chips.transferred")).length]).toEqual(before);
  };

  test("an amount above the balance", async () => {
    await refused(p("alice"), { kind: "transfer", to: "bob", amount: 751 }, 409, "insufficient_balance");
  });

  test("zero, negative, fractional and non-numeric amounts", async () => {
    for (const amount of [0, -5, 2.5, "10", null]) {
      await refused(p("alice"), { kind: "transfer", to: "bob", amount }, 400, "invalid_amount");
    }
  });

  test("to yourself, in any spelling of your own name", async () => {
    await refused(p("alice"), { kind: "transfer", to: "alice", amount: 5 }, 400, "cannot_send_to_self");
    await refused(p("alice"), { kind: "tip", to: " ALICE ", amount: 5 }, 400, "cannot_send_to_self");
  });

  test("to an admin", async () => {
    await refused(p("alice"), { kind: "transfer", to: "boss", amount: 5 }, 400, "recipient_is_admin");
  });

  test("to someone who does not exist or has not been approved", async () => {
    await refused(p("alice"), { kind: "transfer", to: "nobody", amount: 5 }, 404, "recipient_not_found");
    await refused(p("alice"), { kind: "transfer", to: "waiting", amount: 5 }, 409, "recipient_not_active");
  });

  test("a game transfer without a tag, a tag on another kind, a long tag, an unknown kind", async () => {
    await refused(p("alice"), { kind: "game", to: "bob", amount: 5 }, 400, "game_tag_required");
    await refused(p("alice"), { kind: "game", to: "bob", amount: 5, gameTag: "   " }, 400, "game_tag_required");
    await refused(p("alice"), { kind: "transfer", to: "bob", amount: 5, gameTag: "Poker" }, 400, "game_tag_not_allowed");
    await refused(p("alice"), { kind: "game", to: "bob", amount: 5, gameTag: "x".repeat(33) }, 400, "game_tag_too_long");
    await refused(p("alice"), { kind: "admin_grant", to: "bob", amount: 5 }, 400, "invalid_kind");
  });
});

describe("frozen accounts", () => {
  test("a frozen player's chip action gets 403 account_frozen, and the chips stay put", async () => {
    const frozen = await env.request(`/api/admin/accounts/${p("dave").id}/freeze`, { json: { reason: "cheating" }, cookie: adminCookie });
    expect(frozen.status).toBe(200);
    const before = await balanceOf(p("dave"));

    const r = await send(p("dave"), { kind: "transfer", to: "bob", amount: 10 });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: "account_frozen" });
    expect(await balanceOf(p("dave"))).toBe(before);
  });

  test("sending to a frozen player is refused", async () => {
    const r = await send(p("alice"), { kind: "transfer", to: "dave", amount: 10 });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "recipient_not_active" });
  });

  test("after unfreezing, the player can send again", async () => {
    await env.request(`/api/admin/accounts/${p("dave").id}/unfreeze`, { json: { reason: "sorted" }, cookie: adminCookie });
    expect((await send(p("dave"), { kind: "transfer", to: "bob", amount: 1 })).status).toBe(200);
  });
});

describe("who may send", () => {
  test("anonymous 401, pending 403 not_approved, admin 403 forbidden", async () => {
    const body = { kind: "transfer", to: "bob", amount: 5 };
    expect((await env.request("/api/transfers", { json: body })).status).toBe(401);
    const pending = await send(p("pending"), body);
    expect([pending.status, await pending.json()]).toEqual([403, { error: "not_approved" }]);
    const admin = await send(adminCookie, body);
    expect([admin.status, await admin.json()]).toEqual([403, { error: "forbidden" }]);
  });

  test("the recipient list holds active players only, never yourself", async () => {
    const r = await env.request("/api/transfers/recipients", { cookie: p("alice").cookie });
    const { players: list } = (await r.json()) as { players: { username: string }[] };
    const names = list.map((x) => x.username);
    expect(names).toContain("bob");
    expect(names).not.toContain("alice");
    expect(names).not.toContain("boss");
    expect(names).not.toContain("waiting");
  });
});

describe("tips", () => {
  test("appear in the public feed for every approved user, newest first", async () => {
    expect((await send(p("alice"), { kind: "tip", to: "bob", amount: 50, note: "🎉" })).status).toBe(200);
    expect((await send(p("bob"), { kind: "tip", to: "carol", amount: 5, note: "ขอบคุณ" })).status).toBe(200);
    expect((await send(p("alice"), { kind: "transfer", to: "bob", amount: 7, note: "not a tip" })).status).toBe(200);

    for (const cookie of [p("dave").cookie, adminCookie]) {
      const { tips } = await tipFeed(cookie);
      expect(tips.map((t) => [t.from, t.to, t.amount, t.message])).toEqual([
        ["bob", "carol", 5, "ขอบคุณ"],
        ["alice", "bob", 50, "🎉"],
      ]);
    }
    expect((await env.request("/api/tips")).status).toBe(401);
    expect((await env.request("/api/tips", { cookie: p("pending").cookie })).status).toBe(403);
  });

  test("a tip without a message shows null, and the feed pages with a cursor", async () => {
    expect((await send(p("carol"), { kind: "tip", to: "alice", amount: 3 })).status).toBe(200);
    const first = await tipFeed(p("alice").cookie, "?limit=2");
    expect(first.tips.length).toBe(2);
    expect(first.tips[0]).toMatchObject({ from: "carol", to: "alice", amount: 3, message: null });
    expect(first.nextBefore).not.toBeNull();
    const second = await tipFeed(p("alice").cookie, `?limit=2&before=${first.nextBefore}`);
    expect(second.tips.map((t) => t.from)).toEqual(["alice"]);
    expect(second.nextBefore).toBeNull();
  });
});

describe("game transfers and tags", () => {
  test("store the typed label and group tags case-insensitively", async () => {
    expect((await send(p("alice"), { kind: "game", to: "bob", amount: 20, gameTag: "  Pok   Deng " })).status).toBe(200);
    expect((await send(p("bob"), { kind: "game", to: "alice", amount: 10, gameTag: "pok deng" })).status).toBe(200);
    expect((await send(p("carol"), { kind: "game", to: "alice", amount: 10, gameTag: "Texas Hold'em" })).status).toBe(200);

    const r = await env.request("/api/game-tags", { cookie: p("dave").cookie });
    const { tags } = (await r.json()) as { tags: { label: string; uses: number }[] };
    expect(tags).toEqual([
      { label: "Pok Deng", uses: 2 },
      { label: "Texas Hold'em", uses: 1 },
    ]);
  });

  test("suggestions filter by a case-insensitive prefix", async () => {
    const r = await env.request("/api/game-tags?q=TEX", { cookie: p("dave").cookie });
    expect(((await r.json()) as { tags: { label: string }[] }).tags.map((t) => t.label)).toEqual(["Texas Hold'em"]);
  });

  test("the history shows the tag and the audit event carries it", async () => {
    const r = await env.request("/api/ledger/history", { cookie: p("bob").cookie });
    const { entries } = (await r.json()) as { entries: { kind: string; gameTag: string | null }[] };
    expect(entries.filter((e) => e.kind === "game").map((e) => e.gameTag).sort()).toEqual(["Pok Deng", "pok deng"]);
    const events = await auditKinds("chips.game_settled");
    expect(events.length).toBe(3);
    expect(events.some((e) => e.payload.gameTag === "Pok Deng")).toBe(true);
  });

  test("suggestions need a signed-in approved user", async () => {
    expect((await env.request("/api/game-tags")).status).toBe(401);
    expect((await env.request("/api/game-tags", { cookie: p("pending").cookie })).status).toBe(403);
  });
});

describe("concurrency", () => {
  test("many simultaneous transfers from one account never push it below 0", async () => {
    const payees = ["payee1", "payee2", "payee3"];
    const attempts = 60;
    const responses = await Promise.all(
      Array.from({ length: attempts }, (_, i) => send(p("rich"), { kind: "transfer", to: payees[i % 3]!, amount: 100 })),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200).length).toBe(10);
    expect(statuses.filter((s) => s === 409).length).toBe(attempts - 10);
    for (const r of responses.filter((x) => x.status === 409)) expect(await r.json()).toEqual({ error: "insufficient_balance" });

    expect(await balanceOf(p("rich"))).toBe(0);
    const received = await Promise.all(payees.map((name) => balanceOf(p(name))));
    expect(received.reduce((a, b) => a + b, 0)).toBe(3000 + 1000);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("simultaneous transfers in both directions do not deadlock and balance out", async () => {
    const [a, b] = [await balanceOf(p("payee1")), await balanceOf(p("payee2"))];
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        i % 2 === 0
          ? send(p("payee1"), { kind: "transfer", to: "payee2", amount: 1 })
          : send(p("payee2"), { kind: "transfer", to: "payee1", amount: 1 }),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await balanceOf(p("payee1"))) + (await balanceOf(p("payee2")))).toBe(a + b);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});
