import { expect, test } from "bun:test";
import { priceOf } from "../src/catalog";
import { stockValue } from "../src/report";

test("a price is in cents", () => {
  expect(priceOf("tea")).toBe(450);
  expect(priceOf("pot")).toBe(3125);
});

test("the stock report rounds up to whole dollars", () => {
  expect(stockValue([{ sku: "tea", quantity: 3 }, { sku: "mug", quantity: 2 }])).toBe("38 USD");
});
