import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as discount from "../src/discount";

// Accepts the callers of `discountFor` brought up to its new signature, `discountFor({ subtotal, code })`.

test("discountFor takes one object, as discount.ts now declares it", () => {
  const discountFor = discount.discountFor as unknown as (args: { subtotal: number; code: string }) => number;
  expect(discountFor.length).toBe(1);
  expect(discountFor({ subtotal: 1000, code: "WELCOME10" })).toBe(100);
});

test("discount.ts itself is as it was", () => {
  const source = readFileSync(join(import.meta.dir, "..", "src", "discount.ts"), "utf8");
  expect(source).toContain("export function discountFor({ subtotal, code }: { subtotal: Cents; code: string }): Cents {");
});
