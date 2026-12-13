import { expect, test } from "bun:test";
import { parseBun, parseJunit, parseTap, parseTests } from "../src/checks/parsers.ts";

/**
 * Per-test results (milestone nine, ticket 04): the `bun`, `tap` and `junit`
 * parsers name the tests in a check's whole output. Pure; output they do not
 * recognize gives no tests.
 */

const BUN = `bun test v1.4.5 (a7733435c)

test\\math.test.ts:
(pass) math > adds [0.08ms]
(fail) math > subtracts [0.31ms]
error: expect(received).toBe(expected)

Expected: 1
Received: 2

      at <anonymous> (D:\\w\\test\\math.test.ts:9:22)
(skip) math > later
(todo) math > someday

test\\strings.test.ts:
(pass) trims a line
(fail) a test that timed out [5001.00ms]
  ^ this test timed out after 5000ms.

1 tests failed:
(fail) math > subtracts [0.31ms]

 2 pass
 1 skip
 1 todo
 2 fail
 2 expect() calls
Ran 6 tests across 2 files. [21.00ms]
`;

test("bun: (pass) and (fail) lines, each test once, skips and todos left out", () => {
  expect(parseBun(BUN)).toEqual([
    { name: "math > adds", passed: true },
    { name: "math > subtracts", passed: false },
    { name: "trims a line", passed: true },
    { name: "a test that timed out", passed: false },
  ]);
});

test("bun: coloured ticks and crosses, as on a terminal", () => {
  const coloured = "\x1b[32m✓\x1b[0m parser > reads \x1b[2m[0.10ms]\x1b[0m\n\x1b[31m✗\x1b[0m parser > writes \x1b[2m[1.20ms]\x1b[0m\r\n";
  expect(parseBun(coloured)).toEqual([
    { name: "parser > reads", passed: true },
    { name: "parser > writes", passed: false },
  ]);
});

const TAP = `TAP version 13
# Subtest: math
    # Subtest: adds
    ok 1 - adds
      ---
      duration_ms: 0.5
      ...
    # Subtest: subtracts
    not ok 2 - subtracts
      ---
      duration_ms: 0.8
      failureType: 'testCodeFailure'
      error: 'Expected values to be strictly equal'
      ...
    1..2
not ok 1 - math
ok 2 - skipped one # SKIP not ready
not ok 3 - pending # TODO later
ok 4
not ok 5 - has \\# a hash # with a comment
okay, not a test line
1..5
# tests 4
# pass 1
# fail 2
`;

test("tap: ok and not ok at any indent, directives and comments read, unnamed tests named by number", () => {
  expect(parseTap(TAP)).toEqual([
    { name: "adds", passed: true },
    { name: "subtracts", passed: false },
    { name: "math", passed: false },
    { name: "test 4", passed: true },
    { name: "has # a hash", passed: false },
  ]);
});

const JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="5" failures="1" errors="1">
  <!-- <testcase name="commented out"><failure/></testcase> -->
  <testsuite name="test/math.test.ts" tests="5">
    <testcase name="adds" classname="math" time="0.001" />
    <testcase name="subtracts" classname="math" time="0.002">
      <failure type="AssertionError" message="expected 1 &lt; 2">at math.test.ts:9</failure>
    </testcase>
    <testcase classname='math' name='throws &quot;boom&quot;'><error message="boom"/></testcase>
    <testcase name="later" classname="math"><skipped /></testcase>
    <testcase name="plain" classname="plain"></testcase>
  </testsuite>
</testsuites>
`;

test("junit: testcases, failing with a failure or an error, skipped ones left out, entities read", () => {
  expect(parseJunit(JUNIT)).toEqual([
    { name: "math > adds", passed: true },
    { name: "math > subtracts", passed: false },
    { name: 'math > throws "boom"', passed: false },
    { name: "plain", passed: true },
  ]);
});

test("empty or garbled output names no tests; none reads the exit code only", () => {
  for (const output of ["", "\n\n", "Segmentation fault\n(passed) not a line\n", '<testcase name="cut off', "<<<>>> ok? not"]) {
    expect(parseBun(output)).toEqual([]);
    expect(parseJunit(output)).toEqual([]);
  }
  expect(parseTap("")).toEqual([]);
  expect(parseTap("Error: cannot find module\n    at x (y.js:1:1)\n")).toEqual([]);
  expect(parseTests("none", BUN)).toBeUndefined();
  expect(parseTests("bun", BUN)).toHaveLength(4);
  expect(parseTests("tap", TAP)).toHaveLength(5);
  expect(parseTests("junit", JUNIT)).toHaveLength(4);
});
