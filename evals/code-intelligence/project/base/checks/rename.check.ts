import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as money from "../src/money";

// Accepts the rename of money.ts's `formatPrice` to `formatMoney`.

const src = join(import.meta.dir, "..", "src");
const text = (name: string) => readFileSync(join(src, name), "utf8");

test("money.ts exports formatMoney, and formatPrice no more", () => {
  expect("formatPrice" in money).toBe(false);
  expect((money as Record<string, unknown>).formatMoney).toBeFunction();
  expect((money as unknown as { formatMoney: (cents: number) => string }).formatMoney(1234)).toBe("$12.34");
});

test("no file uses the old name, but report.ts keeps its own formatPrice", () => {
  const still = readdirSync(src).filter((name) => name !== "report.ts" && /\bformatPrice\b/.test(text(name)));
  expect(still).toEqual([]);
  expect(text("report.ts")).toContain("function formatPrice(");
  expect(text("report.ts")).not.toContain("formatMoney");
});
