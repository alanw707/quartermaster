import { expect, test } from "bun:test";
import { priceCoverage, requestActivity } from "../src/coverage.ts";
import type { TurnUsage } from "../src/cost.ts";

const turn: TurnUsage = {
  turn: 1, provider: "example", model: "test", requests: 2, countedLocally: false,
  tokens: { input: 19, cacheRead: 3, cacheWrite: 7, output: 2 }, context: { tokens: 29, limit: null },
  cost: { provider: "example", unit: "USD", amount: 0 }, price: null,
};

test("price coverage counts cached input once, includes known zero prices and separates notional work", () => {
  expect(priceCoverage([
    turn,
    { ...turn, requests: 1, cost: null, countedLocally: true, cacheReported: false },
    { ...turn, requests: 3, cost: { provider: "plan", unit: "credits", amount: 2, notional: true } },
    { ...turn, requests: 0 },
  ])).toEqual({ replies: 6, pricedReplies: 5, tokens: 93, pricedTokens: 62, estimated: true, cacheUnknown: true, notionalReplies: 3 });
  expect(priceCoverage([])).toMatchObject({ replies: 0, pricedReplies: 0, tokens: 0 });
});

test("attempts preserve failures, unknown bytes, missing usage and retries", () => {
  const tokens = { sent: 29, input: 19, cached: 3, written: 7, output: 2, cacheReported: true };
  expect(requestActivity([
    { byteLength: 10, failed: true, retry: false, tokens: null },
    { byteLength: null, failed: true, retry: true, tokens },
    { byteLength: 24, failed: false, retry: true, tokens },
    { byteLength: 8, failed: false, retry: false, tokens: null },
  ])).toEqual({ requests: 4, retries: 2, failed: 2, failedWithoutUsage: 1, bytes: 42, missingBytes: 1 });
});
