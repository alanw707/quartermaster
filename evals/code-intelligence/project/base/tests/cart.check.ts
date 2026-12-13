import { expect, test } from "bun:test";
import { cartSummary, subtotal, total } from "../src/cart";

const order = { lines: [{ sku: "tea", quantity: 2 }, { sku: "mug", quantity: 1 }] };

test("the subtotal adds the lines up", () => {
  expect(subtotal(order)).toBe(2100);
});

test("a code takes its discount off the total", () => {
  expect(total(order)).toBe(2100);
  expect(total({ ...order, code: "WELCOME10" })).toBe(1890);
  expect(total({ ...order, code: "NOPE" })).toBe(2100);
});

test("the summary counts the items and gives the total", () => {
  expect(cartSummary(order)).toBe("3 items, $21.00");
  expect(cartSummary({ lines: [{ sku: "pot", quantity: 1 }], code: "HALF" })).toBe("1 item, $15.62");
});
