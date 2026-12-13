import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { costOf, labelOf } from "../src/index";

// Accepts the rename of Shipment's `qty` to `quantity`, in the code and the tests.

const root = join(import.meta.dir, "..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));

test("no file under src/ or tests/ says qty", () => {
  const still = [...files(join(root, "src")), ...files(join(root, "tests"))].filter((f) => /\bqty\b/.test(readFileSync(f, "utf8"))).map((f) => relative(root, f));
  expect(still).toEqual([]);
});

test("a shipment's quantity is what is counted", () => {
  const shipment = { id: "S-9", zone: "valley", weightKg: 1, quantity: 4 } as any;
  const one = costOf({ ...shipment, quantity: 1 });
  expect(costOf(shipment)).toBe(one * 4);
  expect(labelOf(shipment)).toContain("4 × 1 kg");
});
