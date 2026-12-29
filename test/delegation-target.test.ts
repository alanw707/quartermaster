import { expect, test } from "bun:test";
import { confirmDestination } from "../src/serve/delegation-target.ts";

test("cross-repo acceptance needs both the previewed HEAD and the confirmed session", () => {
  const target = { sessionId: "target", head: "new" };
  expect(() => confirmDestination(target, "old", "target")).toThrow("Preview");
  expect(() => confirmDestination(target, undefined, "target")).toThrow("Preview");
  expect(() => confirmDestination(undefined, "old", "target")).toThrow("Preview");
  expect(() => confirmDestination(target, "new", "other")).toThrow("Confirm");
  expect(() => confirmDestination(target, "new", undefined)).toThrow("Confirm");
  expect(() => confirmDestination(target, "new", "target")).not.toThrow();
  expect(() => confirmDestination(undefined, undefined, undefined)).not.toThrow();
});
