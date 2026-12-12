import { expect, test } from "bun:test";
import { contextWarns, contextWords, costOfText, tokenWords, turnTokens, usageWords } from "../ui/state/working-line.ts";

/** Milestone six, spec section 6: the Working Line's figures from usage_progress plus a local count. */

const turn = { input: 12_000, output: 400, cacheRead: 6_000, cacheWrite: 0 };

test("the turn's tokens are the core's figures, plus what streams now counted locally and marked ~", () => {
  expect(turnTokens({ turn, streamed: 0 })).toEqual({ tokens: 18_400, estimated: false });
  expect(tokenWords({ turn, streamed: 0 })).toBe("18.4k tokens");
  // 400 characters streamed since the last response's figures: 100 tokens, an estimate.
  expect(turnTokens({ turn, streamed: 400 })).toEqual({ tokens: 18_500, estimated: true });
  expect(tokenWords({ turn, streamed: 400 })).toBe("~18.5k tokens");
});

test("the context is a percentage of the limit, or tokens with no limit known; it warns from 80%", () => {
  expect(contextWords({ tokens: 82_000, limit: 200_000 })).toBe("context 41%");
  expect(contextWords({ tokens: 72_100, limit: null })).toBe("context 72.1k");
  expect(contextWarns({ tokens: 159_000, limit: 200_000 })).toBe(false);
  expect(contextWarns({ tokens: 160_000, limit: 200_000 })).toBe(true);
  expect(contextWarns({ tokens: 900_000, limit: null })).toBe(false);
});

test("a turn's usage reads as one quiet line: its tokens and its cost in short", () => {
  const tokens = { input: 17_900, output: 540, cacheRead: 0, cacheWrite: 0 };
  expect(usageWords(tokens, costOfText("$0.061800 (anthropic, USD)"))).toBe("18.4k tokens · $0.062");
  expect(usageWords(tokens, costOfText("1.500000 (copilot, credits, notional)"))).toBe("18.4k tokens · 1.5 credits (notional)");
  // No price known: the tokens alone.
  expect(costOfText("price unknown for some-model (anthropic)")).toBeUndefined();
  expect(costOfText("none (no response)")).toBeUndefined();
  expect(usageWords(tokens)).toBe("18.4k tokens");
});
