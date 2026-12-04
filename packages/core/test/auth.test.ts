import { describe, expect, test } from "bun:test";
import { checkLoginThrottle, normalizeUsername, parseLoginInput } from "../src/index.ts";

describe("normalizeUsername", () => {
  test("trims and lowercases so Alice and alice are the same account", () => {
    expect(normalizeUsername("  Alice ")).toBe("alice");
  });
});

describe("parseLoginInput", () => {
  test("accepts a username and password", () => {
    const r = parseLoginInput({ username: " Bob ", password: "pw" });
    expect(r).toEqual({ ok: true, value: { username: "bob", password: "pw" } });
  });

  test("refuses an empty username or password as a value, not a throw", () => {
    expect(parseLoginInput({ username: " ", password: "pw" })).toEqual({
      ok: false,
      error: { kind: "empty_username" },
    });
    expect(parseLoginInput({ username: "bob", password: "" })).toEqual({
      ok: false,
      error: { kind: "empty_password" },
    });
  });
});

describe("checkLoginThrottle", () => {
  const policy = { maxFailures: 5 };

  test("allows attempts below the failure limit", () => {
    expect(checkLoginThrottle(4, policy)).toEqual({ ok: true, value: undefined });
  });

  test("throttles at the failure limit", () => {
    expect(checkLoginThrottle(5, policy)).toEqual({
      ok: false,
      error: { kind: "too_many_attempts" },
    });
  });
});
