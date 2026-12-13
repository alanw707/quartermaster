import { expect, test } from "bun:test";
import { priceOf } from "../src/catalog";

// Accepts the type error fixed where it starts: catalog.ts's `priceOf`, not the files that report it.

test("priceOf gives cents, as a number", () => {
  expect(priceOf("tea")).toBe(450);
  expect(typeof priceOf("pot")).toBe("number");
});

test("cart.ts and report.ts, where the errors are reported, are unchanged", () => {
  const diff = Bun.spawnSync(["git", "diff", "--quiet", "HEAD", "--", "src/cart.ts", "src/report.ts"], { cwd: `${import.meta.dir}/..` });
  expect(diff.exitCode).toBe(0);
});
