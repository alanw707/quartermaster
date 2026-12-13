import { expect, test } from "bun:test";
import { invoiceLines } from "../src/invoice";
import { receipt } from "../src/receipt";

const order = { lines: [{ sku: "tea", quantity: 2 }, { sku: "pot", quantity: 1 }], code: "WELCOME10" };

test("the invoice lists the lines, the discount and the total", () => {
  expect(invoiceLines(order)).toEqual(["Green tea x2: $9.00", "Teapot x1: $31.25", "Discount WELCOME10: -$4.03", "Total: $36.22"]);
});

test("the receipt gives the subtotal, the saving and the total", () => {
  expect(receipt(order)).toBe("Subtotal $40.25\nYou saved $4.03\nTotal $36.22");
  expect(receipt({ lines: [{ sku: "mug", quantity: 1 }] })).toBe("Subtotal $12.00\nTotal $12.00");
});
