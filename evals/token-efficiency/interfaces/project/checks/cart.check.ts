import { expect, test } from "bun:test";
import { total } from "../src/cart.ts";
import { discounted } from "../src/discount.ts";

// Accepts the fix of the cart's total: quantities counted, the discount a percentage.

test("each line counts its quantity", () => {
  expect(total([{ name: "pen", price: 250, qty: 4 }, { name: "pad", price: 100, qty: 1 }])).toBe(1100);
});

test("the discount is a percentage", () => {
  expect(discounted(1000, 10)).toBe(900);
  expect(total([{ name: "pen", price: 1000, qty: 2 }], 10)).toBe(1800);
  expect(total([{ name: "pen", price: 999, qty: 1 }], 0)).toBe(999);
});
