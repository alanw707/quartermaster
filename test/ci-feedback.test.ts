import { expect, test } from "bun:test";
import { failures, summary } from "../scripts/ci-failures.ts";
import { earlyTests } from "../scripts/test-affected.ts";
import { testOptions } from "../scripts/run-tests.ts";

test("test runs isolate personal Git hooks and preserve explicit config and CI parallelism", () => {
  expect(testOptions({}, "win32")).toEqual({ parallel: 1, env: { GIT_CONFIG_GLOBAL: "NUL" } });
  expect(testOptions({}, "linux")).toEqual({ parallel: 6, env: { GIT_CONFIG_GLOBAL: "/dev/null" } });
  const custom = { CI: "true", GIT_CONFIG_GLOBAL: "fixture.gitconfig" };
  expect(testOptions(custom, "win32")).toEqual({ parallel: 3, env: custom });
});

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


test("release checks include unsharded and sharded jobs and discard partial history", () => {
  const job = (id: number, name: string) => ({ id, name, conclusion: "failure", html_url: "job" });
  const report = summary(10, 1, path => {
    if (path.startsWith("workflows/")) return JSON.stringify({ workflow_runs: [9,8].map(id => ({ id, conclusion: "failure" })) });
    if (path.startsWith("runs/10/")) return JSON.stringify({ jobs: [job(1,"checks / test"), job(2,"checks / test (3)"), job(3,"build")] });
    if (path.startsWith("runs/9/")) return JSON.stringify({ jobs: [job(4,"test (1)"), job(5,"test (2)")] });
    if (path.startsWith("runs/8/")) return JSON.stringify({ jobs: [job(6,"test (1)")] });
    if (path === "jobs/5/logs") throw Error("missing");
    return "test/sample.test.ts:\n(fail) example";
  });
  expect(report).toContain("[checks / test]");
  expect(report).toContain("[checks / test (3)]");
  expect(report).not.toContain("[build]");
  expect(report).toContain("Compared with 1 earlier");
  expect(report).toContain("[run 8]");
  expect(report).not.toContain("[run 9]");
  expect(report).toContain("historical logs were unavailable");
});
