import { expect, test } from "bun:test";
import { invoice } from "../src/invoice";
import { SAMPLE_ORDERS } from "../src/orders";
import { receipt } from "../src/receipt";
import { salesReport } from "../src/report";

const [a1, a2, a3, a4] = SAMPLE_ORDERS;

test("an invoice lists the lines and the total", () => {
  const text = invoice(a1!);
  console.log(`[documents] ${text.replace(/\n/g, " | ")}`);
  expect(text).toBe("Invoice A-1 for Ada (5 items)\nnotebook x2: $9.00\npen x3: $3.60\nTotal: $12.60");
});

test("a receipt gives the amount paid", () => {
  console.log(`[documents] ${receipt(a2!)}`);
  expect(receipt(a1!)).toBe("Receipt A-1: $12.60 paid");
  expect(receipt(a2!)).toBe("Receipt A-2: $32.00 paid");
});

test("the sales report counts the orders and gives the total, mean, smallest and largest", () => {
  const text = salesReport([a1!, a2!, a3!, a4!]);
  console.log(`[documents] ${text.replace(/\n/g, " | ")}`);
  const lines = text.split("\n");
  expect(lines).toContain("Sales: 4 orders");
  expect(lines).toContain("Total: $71.09");
  expect(lines).toContain("Mean order: $17.77");
  expect(lines).toContain("Smallest order: $7.50");
  expect(lines).toContain("Largest order: $32.00");
});
