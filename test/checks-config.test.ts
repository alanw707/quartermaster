import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, loadSettings } from "../src/settings.ts";
import { checkListProblem, mergeChecks } from "../src/checks/config.ts";

/**
 * Checks in the config (milestone nine, ticket 01): `checks` and `acceptance`,
 * layered as other settings are (ADR-0012), the list merged by name.
 */

let root: string;
let home: string;
let work: string;
let savedHome: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-checks-config-"));
  home = join(root, "home");
  work = join(root, "work");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(work, ".quartermaster"), { recursive: true });
  savedHome = process.env.QM_HOME;
  process.env.QM_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

const writeUser = (config: unknown) => writeFileSync(join(home, "config.json"), JSON.stringify(config));
const writeProject = (config: unknown) => writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify(config));

test("with no config there are no checks, the baseline and telling the model are on, and nothing is accepted in words", () => {
  const { settings, sources } = loadSettings(work);
  expect(settings.checks).toEqual({ list: [], baseline: true, tellModel: true, knownFailures: [] });
  expect(settings.acceptance).toEqual([]);
  expect(sources["checks.list"]).toBe("default");
});

test("checks given as a list fill in their defaults; acceptance is criteria in words", () => {
  writeProject({
    checks: [
      { name: "typecheck", command: "bun run typecheck" },
      { name: "tests", command: "bun test", required: false, timeoutSeconds: 60, format: "bun" },
    ],
    acceptance: ["The endpoint is documented"],
  });
  const { settings, sources } = loadSettings(work);
  expect(settings.checks.list).toEqual([
    { name: "typecheck", command: "bun run typecheck", required: true, timeoutSeconds: 600, format: "none" },
    { name: "tests", command: "bun test", required: false, timeoutSeconds: 60, format: "bun" },
  ]);
  expect(settings.acceptance).toEqual(["The endpoint is documented"]);
  expect(sources["checks.list"]).toBe("project");
  expect(sources.acceptance).toBe("project");
});

test("checks given as a section set the list and the other check settings", () => {
  writeProject({ checks: { list: [{ name: "lint", command: "bun run lint" }], baseline: false, tellModel: false, knownFailures: ["lint"] } });
  const { settings } = loadSettings(work);
  expect(settings.checks).toEqual({
    list: [{ name: "lint", command: "bun run lint", required: true, timeoutSeconds: 600, format: "none" }],
    baseline: false,
    tellModel: false,
    knownFailures: ["lint"],
  });
});

test("a user's checks run in every project; a project's check of the same name replaces it in its place, and its own are added", () => {
  writeUser({ checks: [{ name: "typecheck", command: "tsc" }, { name: "secrets", command: "gitleaks detect" }], acceptance: ["user's"] });
  writeProject({ checks: { list: [{ name: "typecheck", command: "bun run typecheck", timeoutSeconds: 30 }, { name: "tests", command: "bun test" }] } });
  const { settings, sources } = loadSettings(work);
  expect(settings.checks.list.map((check) => [check.name, check.command, check.timeoutSeconds])).toEqual([
    ["typecheck", "bun run typecheck", 30],
    ["secrets", "gitleaks detect", 600],
    ["tests", "bun test", 600],
  ]);
  expect(sources["checks.list"]).toBe("project");
  // The user's other check settings stay unless the project sets them.
  expect(settings.checks.baseline).toBe(true);
  expect(settings.acceptance).toEqual(["user's"]);
});

test("a bad check is a clear error naming the file and the check", () => {
  const cases: [unknown, string][] = [
    [{ checks: [{ name: "tests" }] }, `has a "checks" that has a check "tests" whose "command" is not a command line`],
    [{ checks: [{ command: "bun test" }] }, `has a "checks" that has a check number 1 with no "name"`],
    [{ checks: [{ name: "a", command: "x" }, { name: "a", command: "y" }] }, `has two checks named "a"`],
    [{ checks: [{ name: "slow", command: "x", timeoutSeconds: 0 }] }, `has a check "slow" whose "timeoutSeconds" is not a number of seconds above 0`],
    [{ checks: [{ name: "t", command: "x", format: "xml" }] }, `has a check "t" whose "format" is not one of "none", "bun", "tap", "junit"`],
    [{ checks: [{ name: "t", command: "x", timeoutMs: 5 }] }, `has a check "t" with "timeoutMs", which a check does not have`],
    [{ checks: [{ name: "t", command: "x", required: "yes" }] }, `has a check "t" whose "required" is not true or false`],
    [{ checks: { list: "bun test" } }, `has a "checks.list" that is not a list of checks`],
    [{ checks: { knownFailures: "e2e" } }, `has a "checks.knownFailures" that is not a list of check names`],
    [{ checks: "bun test" }, `has a "checks" that is not an object`],
    [{ acceptance: "it works" }, `has a "acceptance" that is not a list of criteria in words`],
  ];
  for (const [config, words] of cases) {
    writeProject(config);
    let caught: unknown;
    try {
      loadSettings(work);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    expect((caught as Error).message).toContain(join(work, ".quartermaster", "config.json"));
    expect((caught as Error).message).toContain(words);
  }
});

test("the pure helpers: a right list has no problem, and merging keeps order", () => {
  expect(checkListProblem([{ name: "a", command: "x", required: false, timeoutSeconds: 1.5, format: "tap" }])).toBeUndefined();
  const a = { name: "a", command: "1", required: true, timeoutSeconds: 600, format: "none" as const };
  const b = { ...a, name: "b" };
  expect(mergeChecks([a, b], [{ ...a, command: "2" }]).map((c) => c.command)).toEqual(["2", "1"]);
});

test("automatic exclusions accept only relative paths and recursive extension patterns", () => {
  const problem = (autoIgnore: unknown) => checkListProblem([{ name: "types", command: "tsc", autoIgnore }]);
  expect(problem(["ui/**/*.css", "docs/**/*.md", "README.md"])).toBeUndefined();
  for (const invalid of ["README.md", ["*"], ["../other.ts"], ["/src"], [3], ["ui/**"]]) expect(problem(invalid)).toContain("autoIgnore");
});
