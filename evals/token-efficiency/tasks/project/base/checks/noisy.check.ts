import { expect, test } from "bun:test";
import { plural, slugify, truncate } from "../src/text";

// Accepts the fix of the failing text tests: the helpers behave as documented, whatever the tests say.

test("slugify drops hyphens at both ends", () => {
  expect(slugify("  Hello, World!  ")).toBe("hello-world");
  expect(slugify("--a--")).toBe("a");
});

test("truncate keeps the whole within the limit, the dots included", () => {
  expect(truncate("abcdefghij", 8)).toBe("abcde...");
  expect(truncate("abcdefghij", 10)).toBe("abcdefghij");
  expect(truncate("abcdefghij", 9).length).toBe(9);
});

test("plural is singular for one only", () => {
  expect(plural(0, "item")).toBe("0 items");
  expect(plural(1, "item")).toBe("1 item");
  expect(plural(-1, "refund")).toBe("-1 refunds");
});
