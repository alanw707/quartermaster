import { expect, test } from "bun:test";
import * as money from "../src/money";

// Accepts money.ts's unused exports removed: what no other file imports is no longer exported, and what nothing
// uses at all is gone (`noUnusedLocals` in tsconfig.json makes the typecheck say so).

test("money.ts exports only what other files import", () => {
  expect(Object.keys(money).sort()).toEqual(["formatPrice", "parseCents"]);
});

test("formatting still rounds to a whole cent", () => {
  expect(money.formatPrice(1234.6)).toBe("$12.35");
  expect(money.parseCents("0.125")).toBe(13);
});
