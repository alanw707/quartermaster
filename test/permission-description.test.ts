/**
 * The permission prompt says what allowing a command can cost: one the model
 * gave more time than the default says how long it may run.
 */
import { expect, test } from "bun:test";
import { describeCall } from "../src/permissions.ts";

const heading = (args: object) => describeCall("shell", args).split("\n")[0];

test("a command with no timeout, or the default or less, is described as before", () => {
  expect(describeCall("shell", { command: "git status" })).toBe("Permission needed to run a command:\n  | git status");
  expect(heading({ command: "x", timeout: 120 })).toBe("Permission needed to run a command:");
  expect(heading({ command: "x", timeout: 30 })).toBe("Permission needed to run a command:");
});

test("a command given more time than the default says how long it may run", () => {
  expect(describeCall("shell", { command: "bun test", timeout: 600 })).toBe("Permission needed to run a command, which may run for up to 10 minutes:\n  | bun test");
  expect(heading({ command: "x", timeout: 180 })).toBe("Permission needed to run a command, which may run for up to 3 minutes:");
  expect(heading({ command: "x", timeout: 150 })).toBe("Permission needed to run a command, which may run for up to 150 seconds:");
  // More than the tool allows is said as what it will get.
  expect(heading({ command: "x", timeout: 99999 })).toBe("Permission needed to run a command, which may run for up to 60 minutes:");
});
