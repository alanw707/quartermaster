import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { invoice } from "../src/invoice";
import { SAMPLE_ORDERS } from "../src/orders";
import { receipt } from "../src/receipt";
import { salesReport } from "../src/report";

// Accepts the change to format every amount with money.ts's formatMoney.

const src = join(import.meta.dir, "..", "src");
const text = (name: string) => readFileSync(join(src, name), "utf8");
const order = (id: string) => SAMPLE_ORDERS.find((o) => o.id === id)!;

test("no file but money.ts formats money by hand, and the paperwork imports formatMoney", () => {
  expect(readdirSync(src).filter((name) => name !== "money.ts" && /toFixed\(/.test(text(name)))).toEqual([]);
  for (const name of ["invoice.ts", "receipt.ts", "report.ts"]) expect(text(name)).toMatch(/import \{[^}]*\bformatMoney\b[^}]*\} from "\.\/money"/);
});

test("negative amounts carry their sign in front of the dollar sign", () => {
  expect(receipt(order("A-5"))).toBe("Receipt A-5: -$32.00 refunded");
  expect(invoice(order("A-3")).split("\n")).toContain("notebook x-1: -$4.50");
  expect(salesReport(SAMPLE_ORDERS).split("\n")).toContain("Smallest order: -$32.00");
});

test("positive amounts are as they were", () => {
  expect(receipt(order("A-1"))).toBe("Receipt A-1: $12.60 paid");
  expect(invoice(order("A-1"))).toBe("Invoice A-1 for Ada (5 items)\nnotebook x2: $9.00\npen x3: $3.60\nTotal: $12.60");
});
