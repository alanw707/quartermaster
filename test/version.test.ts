import { afterEach, beforeEach, expect, test } from "bun:test";
import pkg from "../package.json";
import { sandbox, type Sandbox } from "./harness.ts";

let box: Sandbox;
beforeEach(() => {
  box = sandbox();
});
afterEach(() => box.cleanup());

test("qm --version prints the version and the commit it was built from", async () => {
  const { code, stdout } = await box.run(["--version"]);
  expect(code).toBe(0);
  expect(stdout.trim()).toMatch(/^qm \d+\.\d+\.\d+ \(commit [0-9a-f]{7,}(-dirty)?(, running from source)?\)$/);
  expect(stdout).toContain(`qm ${pkg.version} `);
  // A compiled executable must not claim to be running from source, and the reverse.
  expect(stdout.includes("running from source")).toBe(!process.env.QM_CLI);
});
