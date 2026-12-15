import { afterEach, beforeEach, expect, test } from "bun:test";
import pkg from "../package.json";
import { sandbox, type Sandbox } from "./harness.ts";

let box: Sandbox;
beforeEach(() => {
  box = sandbox();
});
afterEach(() => box.cleanup());

test("qm license carries the repository license even outside the checkout", async () => {
  const { code, stdout } = await box.run(["license"]);
  expect(code).toBe(0);
  const expected = await Bun.file(new URL("../LICENSE", import.meta.url)).text();
  expect(stdout.trim().replaceAll("\r\n", "\n")).toBe(expected.trim().replaceAll("\r\n", "\n"));
});

test("qm --version prints the version and the commit it was built from", async () => {
  const { code, stdout } = await box.run(["--version"]);
  expect(code).toBe(0);
  expect(stdout.trim()).toMatch(/^qm \d+\.\d+\.\d+ \(commit [0-9a-f]{7,}(-dirty)?(, running from source)?\)$/);
  expect(stdout).toContain(`qm ${pkg.version} `);
  // A compiled executable must not claim to be running from source, and the reverse.
  expect(stdout.includes("running from source")).toBe(!process.env.QM_CLI);
});
