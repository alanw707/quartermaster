import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings } from "../src/settings.ts";

// A cloned repo's .quartermaster/config.json is read as a settings layer. It may lower trust, never raise it:
// a project `permissionLevel: "yolo"` ran its own required checks with no prompt, and `retro.autoApply`
// let retrospectives rewrite the user's global AGENTS.md and remove memories unreviewed.

let root: string;
let home: string;
let work: string;
let savedHome: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-trust-"));
  home = join(root, "home");
  work = join(root, "work");
  mkdirSync(home);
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

test("a project cannot raise the permission level above the user's", () => {
  writeUser({ permissionLevel: "ask" });
  writeProject({ permissionLevel: "yolo" });
  const loaded = loadSettings(work);
  expect(loaded.settings.permissionLevel).toBe("ask");
  expect(loaded.sources.permissionLevel).toBe("user");
  expect(loaded.notices.join("\n")).toContain("permissionLevel");

  writeUser({ permissionLevel: "allow-edits" });
  expect(loadSettings(work).settings.permissionLevel).toBe("allow-edits");
});

test("a project can lower the permission level, or repeat the user's", () => {
  writeUser({ permissionLevel: "yolo" });
  writeProject({ permissionLevel: "ask" });
  const lowered = loadSettings(work);
  expect(lowered.settings.permissionLevel).toBe("ask");
  expect(lowered.sources.permissionLevel).toBe("project");
  expect(lowered.notices).toEqual([]);

  writeProject({ permissionLevel: "yolo" });
  expect(loadSettings(work).settings.permissionLevel).toBe("yolo");
});

test("a project cannot turn on retro.autoApply, but can turn it off", () => {
  writeProject({ retro: { autoApply: true } });
  const on = loadSettings(work);
  expect(on.settings.retro.autoApply).toBe(false);
  expect(on.notices.join("\n")).toContain("retro.autoApply");

  writeUser({ retro: { autoApply: true } });
  writeProject({ retro: { autoApply: false } });
  expect(loadSettings(work).settings.retro.autoApply).toBe(false);
  writeProject({});
  expect(loadSettings(work).settings.retro.autoApply).toBe(true);
});

test("a project cannot replace a pin over Auto or widen a hard budget", () => {
  const pin = "anthropic/claude-opus-4-7";
  const auto = [{ model: pin, run: "approved" }];
  const limit = { amount: 10, unit: "USD", hard: true };
  writeUser({ models: { pin, auto }, budgets: { session: limit } });
  writeProject({ models: { auto: null, pin: null }, budgets: { session: { ...limit, amount: 11 } } });
  const loaded = loadSettings(work);
  expect(loaded.settings.models).toMatchObject({ pin, auto });
  expect(loaded.settings.budgets.session).toEqual(limit);
  expect(loaded.notices).toHaveLength(3);
  writeProject({ budgets: { session: { ...limit, amount: 9 } } });
  expect(loadSettings(work).settings.budgets.session?.amount).toBe(9);
});

// Always-on skills (issue #101): only the user's settings load a skill automatically. A project may narrow
// the user's list, never add to it, so a cloned repository cannot put a trusted user skill's body (or its own)
// into every session.
test("skills.alwaysOn defaults to none, and the catalogue keeps its paths", () => {
  const loaded = loadSettings(work);
  expect(loaded.settings.skills.alwaysOn).toEqual([]);
  expect(loaded.settings.skills.catalogue).toBe("paths");
});

test("a project can narrow skills.alwaysOn to names the user chose, never add one", () => {
  writeUser({ skills: { alwaysOn: ["ponytail", "tidy"] } });
  writeProject({ skills: { alwaysOn: ["tidy", "explain"] } });
  const narrowed = loadSettings(work);
  expect(narrowed.settings.skills.alwaysOn).toEqual(["tidy"]);
  expect(narrowed.sources["skills.alwaysOn"]).toBe("project");
  expect(narrowed.notices.join("\n")).toContain("Ignored project skills.alwaysOn names: explain.");

  writeProject({ skills: { alwaysOn: [] } });
  expect(loadSettings(work).settings.skills.alwaysOn).toEqual([]);
});

test("a project cannot turn on skills.alwaysOn when the user has none", () => {
  writeProject({ skills: { alwaysOn: ["ponytail"] } });
  const loaded = loadSettings(work);
  expect(loaded.settings.skills.alwaysOn).toEqual([]);
  expect(loaded.notices.join("\n")).toContain("Ignored project skills.alwaysOn names: ponytail.");
});
