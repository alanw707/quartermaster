import { expect, test } from "bun:test";
import { failures } from "../scripts/ci-failures.ts";
import { earlyTests } from "../scripts/test-affected.ts";

test("early feedback prioritizes changed tests without changing the full list", () => {
  const files = ["slow", "fast", "changed", "new"];
  expect(earlyTests(files, ["changed"], { slow: 60000, fast: 5000, changed: 45000 }))
    .toEqual(["changed", "fast", "new"]);
  expect(files).toEqual(["slow", "fast", "changed", "new"]);
  expect(earlyTests(["long"], ["long"], { long: 70000 })).toEqual(["long"]);
  expect(earlyTests([], [], {})).toEqual([]);
});

test("failure identities include the file and omit timings, log payloads and duplicate summaries", () => {
  const log = [
    "##[group]test\\ui-layout.test.ts:",
    "error: expect(received).toBe(true)",
    "Received: private content",
    "(fail) sample [302.01ms]",
    "##[endgroup]",
    "##[group]test/code-tools.test.ts:",
    "EPIPE: broken pipe, write",
    "(fail) sample [5.3ms]",
    "(pass) bun: (pass) and (fail) lines",
    "2 tests failed:",
    "(fail) sample [302.01ms]",
    "(fail) sample [5.3ms]",
  ].map(s => "2026-12-16T13:42:59.1234567Z " + s).join("\r\n");
  expect([...failures(log)]).toEqual([
    ["test/ui-layout.test.ts — sample", "UI"],
    ["test/code-tools.test.ts — sample", "Process pipe"],
  ]);
});

test("timeouts take precedence over browser classification and do not leak into the next case", () => {
  const log = "test/session-browser.test.ts:\n(fail) crash [30000ms]\n  ^ this test timed out after 30000ms.\n(fail) restore [98ms]";
  expect([...failures(log).values()]).toEqual(["Timeout", "Browser"]);
  expect(failures("##[error]build failed").size).toBe(0);
});
