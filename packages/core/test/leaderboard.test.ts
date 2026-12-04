import { describe, expect, test } from "bun:test";
import { groupTagBoards, overallNets, rankBoard, type TagNetRow } from "../src/index.ts";

const tagRow = (over: Partial<TagNetRow> & { playerId: string; username: string }): TagNetRow => ({
  key: "poker",
  label: "Poker",
  lastEntryId: 1,
  net: 0,
  ...over,
});

describe("rankBoard", () => {
  test("ranks by score, highest first, ties sharing a rank and the next rank skipped", () => {
    const ranked = rankBoard([
      { id: "a", name: "alice", score: 300 },
      { id: "b", name: "bob", score: 900 },
      { id: "c", name: "cara", score: 300 },
      { id: "d", name: "dan", score: 0 },
    ]);
    expect(ranked.map((r) => [r.rank, r.name, r.score])).toEqual([
      [1, "bob", 900],
      [2, "alice", 300],
      [2, "cara", 300],
      [4, "dan", 0],
    ]);
  });

  test("lists ties by name", () => {
    const ranked = rankBoard([
      { id: "y", name: "yuki", score: 5 },
      { id: "x", name: "adam", score: 5 },
    ]);
    expect(ranked.map((r) => r.name)).toEqual(["adam", "yuki"]);
    expect(ranked.map((r) => r.rank)).toEqual([1, 1]);
  });

  test("orders negative scores below zero", () => {
    const ranked = rankBoard([
      { id: "a", name: "alice", score: -250 },
      { id: "b", name: "bob", score: 200 },
      { id: "c", name: "cara", score: 0 },
    ]);
    expect(ranked.map((r) => r.name)).toEqual(["bob", "cara", "alice"]);
  });

  test("an empty board ranks nothing", () => {
    expect(rankBoard([])).toEqual([]);
  });
});

describe("groupTagBoards", () => {
  test("groups tags by their case-insensitive key and keeps one label per key", () => {
    const boards = groupTagBoards([
      tagRow({ playerId: "a", username: "alice", key: "poker", label: "Poker", lastEntryId: 4, net: -200 }),
      tagRow({ playerId: "b", username: "bob", key: "POKER", label: "POKER", lastEntryId: 7, net: 200 }),
      tagRow({ playerId: "a", username: "alice", key: "Kongkang", label: "Kongkang", lastEntryId: 9, net: 250 }),
    ]);
    expect(boards.map((b) => b.key)).toEqual(["kongkang", "poker"]);
    expect(boards[1]!.label).toBe("POKER");
    expect(boards[1]!.players.map((p) => [p.rank, p.name, p.score])).toEqual([
      [1, "bob", 200],
      [2, "alice", -200],
    ]);
    expect(boards[0]!.label).toBe("Kongkang");
    expect(boards[0]!.players.map((p) => [p.rank, p.name, p.score])).toEqual([[1, "alice", 250]]);
  });

  test("the most recently typed label wins the group, decided by lastEntryId", () => {
    const boards = groupTagBoards([
      tagRow({ playerId: "a", username: "alice", label: "Poker", lastEntryId: 10, net: 5 }),
      tagRow({ playerId: "b", username: "bob", label: "poker night", lastEntryId: 11, net: -5 }),
    ]);
    expect(boards[0]!.label).toBe("poker night");
  });

  test("a Player who neither won nor lost still holds their place at zero", () => {
    const boards = groupTagBoards([
      tagRow({ playerId: "a", username: "alice", net: 100 }),
      tagRow({ playerId: "b", username: "bob", key: "poker", label: "Poker", lastEntryId: 2, net: -100 }),
      tagRow({ playerId: "c", username: "cara", key: "poker", label: "Poker", lastEntryId: 3, net: 0 }),
    ]);
    expect(boards[0]!.players.map((p) => [p.name, p.score])).toEqual([
      ["alice", 100],
      ["cara", 0],
      ["bob", -100],
    ]);
  });

  test("no rows make no boards", () => {
    expect(groupTagBoards([])).toEqual([]);
  });
});

describe("overallNets", () => {
  test("sums every Player's per-tag nets into one board", () => {
    const overall = overallNets([
      tagRow({ playerId: "a", username: "alice", key: "poker", net: -200 }),
      tagRow({ playerId: "b", username: "bob", key: "poker", net: 200 }),
      tagRow({ playerId: "a", username: "alice", key: "kongkang", net: 250 }),
    ]);
    expect(overall.map((r) => [r.rank, r.name, r.score])).toEqual([
      [1, "bob", 200],
      [2, "alice", 50],
    ]);
  });

  test("a Player with no rows is absent, one whose games cancel out sits at zero", () => {
    const overall = overallNets([
      tagRow({ playerId: "a", username: "alice", key: "poker", net: 100 }),
      tagRow({ playerId: "b", username: "bob", key: "kongkang", net: -100 }),
      tagRow({ playerId: "c", username: "cara", key: "poker", net: 0 }),
    ]);
    expect(overall.map((r) => [r.name, r.score])).toEqual([
      ["alice", 100],
      ["cara", 0],
      ["bob", -100],
    ]);
  });

  test("no rows make no board", () => {
    expect(overallNets([])).toEqual([]);
  });
});
