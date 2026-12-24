import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  alwaysOnSkills,
  discoverSkills,
  readSkillName,
  expandArguments,
  parseArguments,
  parseFrontmatter,
  commandSkills,
  skillPrompt,
  skillRoots,
  skillsText,
  type Skill,
} from "../src/skills.ts";

test("shared skill paths preserve order, descriptions, exceptions and command-only privacy", () => {
  const root = join(tmpdir(), "long-skill-root", "engineering");
  const skill = (name: string) => ({ name, commandOnly: false, description: "Use for\n" + name, path: join(root, name, "SKILL.md") });
  const alias = { ...skill("other"), name: "alias" };
  const group = [skill("one"), skill("two"), skill("three"), { ...skill("private"), commandOnly: true }, alias];
  const compact = skillsText(group, true);
  expect(compact.length).toBeLessThan(skillsText(group).length);
  expect(compact).toContain(join(root, "<name>", "SKILL.md"));
  expect(compact).toContain("- one: Use for one\n- two: Use for two\n- three: Use for three\n");
  expect(compact).toContain(alias.path);
  expect(compact).not.toContain("private");
  expect(skillsText([alias], true)).toEqual(skillsText([alias]));
});

/**
 * Skills (milestone five, ticket 06): the Agent Skills format found across
 * project and user folders, listed in `{{skills}}`, and run as `/name args` with Pi's argument
 * syntax. These are the module's own tests; test/skills-session.test.ts
 * drives them through `qm run` and `qm serve`.
 */

// ------------------------------------------------------------ arguments

test.each([
  ["", []],
  ["one", ["one"]],
  ["  one   two  ", ["one", "two"]],
  ['"a b" c', ["a b", "c"]],
  ["'a b' c", ["a b", "c"]],
  ['say "it\'s" now', ["say", "it's", "now"]],
  ['x"y z"w', ["xy zw"]],
  ['""', [""]],
  ['a\\ b', ["a b"]],
  [String.raw`C:\work\app.ts`, [String.raw`C:\work\app.ts`]],
  [String.raw`"\\server\my files\app.ts"`, [String.raw`\\server\my files\app.ts`]],
  ['"a \\" b"', ['a " b']],
  [String.raw`"C:\my dir\\" next`, ["C:\\my dir\\", "next"]],
  [String.raw`"C:\\dir\\" next`, ["C:\\\\dir\\", "next"]],
  [String.raw`a\\ b`, ["a\\", "b"]],
  ["C:\\work\\", ["C:\\work\\"]],
  ["'a \\ b'", ["a \\ b"]],
  ['"unclosed thing', ["unclosed thing"]],
])("parseArguments(%p) is %p", (text, expected) => {
  expect(parseArguments(text)).toEqual(expected);
});

test.each([
  // Positional
  ["$1 and $2", "a b", "a and b"],
  ["$2", "a", ""],
  ["$10", "1 2 3 4 5 6 7 8 9 ten", "ten"],
  ["${1}", "a", "a"],
  // All of them
  ["all: $@", "a b c", "all: a b c"],
  ["all: $ARGUMENTS", "a b c", "all: a b c"],
  ["$@", '"a b" c', "a b c"],
  // From the Nth, and L of them
  ["${@:2}", "a b c d", "b c d"],
  ["${@:2:2}", "a b c d", "b c"],
  ["${@:4:5}", "a b c d", "d"],
  ["${@:9}", "a b", ""],
  ["${@:0}", "a b", "a b"],
  // Defaults
  ["${1:-world}", "", "world"],
  ["${1:-world}", "there", "there"],
  ["${2:-two words}", "a", "two words"],
  ['${1:-x}', '""', "x"],
  // One pass: a value is never searched for placeholders itself
  ["$1 $2", "$2 b", "$2 b"],
  ["$ARGUMENTS", "$1", "$1"],
  // Text that only looks like a placeholder stays beside one that is
  ["$1 costs $ 5, ${name}, $x", "it", "it costs $ 5, ${name}, $x"],
])("expandArguments(%p, %p) is %p", (body, args, expected) => {
  expect(expandArguments(body, args)).toEqual({ text: expected, placeholders: true });
});

test("a body with no placeholder is unchanged, and says so", () => {
  expect(expandArguments("Just do it.", "a b")).toEqual({ text: "Just do it.", placeholders: false });
  expect(expandArguments("cost $ 5, ${name}, $x", "a")).toEqual({ text: "cost $ 5, ${name}, $x", placeholders: false });
});

test("the message a skill sends: its body expanded, or the request added when it has no placeholder", () => {
  const skill = { body: "Review $1 carefully." } as any;
  expect(skillPrompt(skill, "src/a.ts")).toBe("Review src/a.ts carefully.");
  const plain = { body: "Review the change." } as any;
  expect(skillPrompt(plain, "")).toBe("Review the change.");
  expect(skillPrompt(plain, "  the tests too ")).toBe("Review the change.\n\nUser request: the tests too");
});

// ------------------------------------------------------------ frontmatter

test("frontmatter: plain, quoted, folded and literal values; the body after it", () => {
  const parsed = parseFrontmatter(
    [
      "---",
      "name: my-skill",
      'description: "Says: hello, world"',
      "argument-hint: '<file> [focus]'",
      "disable-model-invocation: true",
      "license: >",
      "  folded",
      "  text",
      "notes: |",
      "  one",
      "  two",
      "metadata:",
      "  author: someone",
      "---",
      "",
      "Body line.",
      "",
    ].join("\r\n"),
  );
  expect(parsed).toEqual({
    fields: {
      name: "my-skill",
      description: "Says: hello, world",
      "argument-hint": "<file> [focus]",
      "disable-model-invocation": "true",
      license: "folded text",
      notes: "one\ntwo",
      metadata: "",
    },
    body: "Body line.",
  });
});

test("no frontmatter: no fields, the whole text is the body", () => {
  expect(parseFrontmatter("# Title\n\ntext\n")).toEqual({ fields: {}, body: "# Title\n\ntext" });
});

// ------------------------------------------------------------ discovery

let root: string;
const saved = {
  home: process.env.QM_HOME,
  agents: process.env.QM_AGENTS_HOME,
  copilot: process.env.QM_COPILOT_HOME,
  pi: process.env.QM_PI_HOME,
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-skills-"));
  process.env.QM_HOME = join(root, "home", ".quartermaster");
  process.env.QM_AGENTS_HOME = join(root, "home", ".agents");
  process.env.QM_COPILOT_HOME = join(root, "home", ".copilot");
  process.env.QM_PI_HOME = join(root, "home", ".pi");
});

afterEach(() => {
  for (const [name, value] of [
    ["QM_HOME", saved.home], ["QM_AGENTS_HOME", saved.agents],
    ["QM_COPILOT_HOME", saved.copilot], ["QM_PI_HOME", saved.pi],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const skillFile = (name: string, description: string | undefined, extra = "", body = `Do ${name}.`) =>
  ["---", `name: ${name}`, ...(description === undefined ? [] : [`description: ${description}`]), ...(extra ? [extra] : []), "---", body].join("\n");

test("the standard skill folders, in the order a clash is decided", () => {
  const cwd = join(root, "work");
  expect(skillRoots(cwd)).toEqual([
    { path: join(cwd, ".agents", "skills"), layer: "project" },
    { path: join(cwd, ".quartermaster", "skills"), layer: "project" },
    { path: join(cwd, ".github", "skills"), layer: "project" },
    { path: join(cwd, ".pi", "skills"), layer: "project" },
    { path: join(root, "home", ".copilot", "skills"), layer: "user" },
    { path: join(root, "home", ".pi", "agent", "skills"), layer: "user" },
    { path: join(root, "home", ".quartermaster", "skills"), layer: "user" },
    { path: join(root, "home", ".agents", "skills"), layer: "user" },
  ]);
});

test("discovery: every folder, recursively; the first found wins a clash; invalid skills warned about and skipped", () => {
  const cwd = join(root, "work");
  const [projectAgents, projectQm, projectGithub, projectPi, userCopilot, userPi, userQm, userAgents] = skillRoots(cwd).map((r) => r.path);
  put(join(projectAgents!, "review", "SKILL.md"), skillFile("review", "Review a change"));
  put(join(projectAgents!, "group", "deep", "SKILL.md"), skillFile("deep", "Nested two folders down"));
  // A skill's own subfolders are its files, not more skills.
  put(join(projectAgents!, "review", "inner", "SKILL.md"), skillFile("inner", "Not a skill of its own"));
  put(join(projectQm!, "review", "SKILL.md"), skillFile("review", "Loses the clash"));
  put(join(projectQm!, "Bad_Name", "SKILL.md"), skillFile("Bad_Name", "Upper case and an underscore"));
  put(join(projectGithub!, "copilot-project", "SKILL.md"), skillFile("copilot-project", "Copilot repository skill"));
  put(join(projectPi!, "pi-project", "SKILL.md"), skillFile("pi-project", "Pi repository skill"));
  put(join(userCopilot!, "copilot-user", "SKILL.md"), skillFile("copilot-user", "Copilot user skill"));
  put(join(userPi!, "pi-user", "SKILL.md"), skillFile("pi-user", "Pi user skill"));
  put(join(userQm!, "nodesc", "SKILL.md"), skillFile("nodesc", undefined));
  put(join(userQm!, "commit", "SKILL.md"), skillFile("commit", "Write a commit message", "disable-model-invocation: true\nargument-hint: <scope>"));
  put(join(userQm!, "long", "SKILL.md"), skillFile("long", "x".repeat(1025)));
  put(join(userAgents!, "explain", "SKILL.md"), skillFile("explain", "Explain code"));
  put(join(userAgents!, "a".repeat(65), "SKILL.md"), skillFile("a".repeat(65), "Too long a name"));

  const found = discoverSkills(cwd);

  expect(found.skills.map((s) => [s.name, s.path])).toEqual([
    ["deep", join(projectAgents!, "group", "deep", "SKILL.md")],
    ["review", join(projectAgents!, "review", "SKILL.md")],
    ["copilot-project", join(projectGithub!, "copilot-project", "SKILL.md")],
    ["pi-project", join(projectPi!, "pi-project", "SKILL.md")],
    ["copilot-user", join(userCopilot!, "copilot-user", "SKILL.md")],
    ["pi-user", join(userPi!, "pi-user", "SKILL.md")],
    ["commit", join(userQm!, "commit", "SKILL.md")],
    ["explain", join(userAgents!, "explain", "SKILL.md")],
  ]);
  const commit = found.skills.find((s) => s.name === "commit")!;
  expect(commit).toMatchObject({ description: "Write a commit message", argumentHint: "<scope>", commandOnly: true, layer: "user", body: "Do commit." });
  expect(commit.folder).toBe(join(userQm!, "commit"));
  expect(commit.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(found.notices).toEqual([
    `warning: the skill ${join(projectQm!, "Bad_Name", "SKILL.md")} is skipped: its name "Bad_Name" is not lowercase letters, digits and hyphens`,
    `warning: the skill review in ${join(projectQm!, "review", "SKILL.md")} is skipped: ${join(projectAgents!, "review", "SKILL.md")} has the same name`,
    `warning: the skill ${join(userQm!, "long", "SKILL.md")} is skipped: its description is longer than 1024 characters`,
    `warning: the skill ${join(userQm!, "nodesc", "SKILL.md")} is skipped: it has no description`,
    `warning: the skill ${join(userAgents!, "a".repeat(65), "SKILL.md")} is skipped: its name is longer than 64 characters`,
  ]);
});

test("no skills folders: nothing found, nothing said", () => {
  expect(discoverSkills(join(root, "work"))).toEqual({ skills: [], notices: [] });
});

test("{{skills}}: each skill the model may use, as `- name: description (path)`; command-only ones left out", () => {
  const skills = [
    { name: "review", description: "Review a change", path: "/p/review/SKILL.md", commandOnly: false },
    { name: "commit", description: "Write a commit message", path: "/u/commit/SKILL.md", commandOnly: true },
    { name: "explain", description: "Explain code", path: "/u/explain/SKILL.md", commandOnly: false },
  ] as any;
  expect(skillsText(skills)).toBe("\n- review: Review a change (/p/review/SKILL.md)\n- explain: Explain code (/u/explain/SKILL.md)\n");
  expect(skillsText([skills[1]])).toBe("");
  expect(skillsText([{ ...skills[0], description: "Two\n  lines" }])).toBe("\n- review: Two lines (/p/review/SKILL.md)\n");
});

test("skill commands: built-in and extension commands win a clash, with a warning", () => {
  const skills = [
    { name: "review", path: "/p/review/SKILL.md" },
    { name: "end", path: "/p/end/SKILL.md" },
  ] as any;
  expect(commandSkills(skills, ["handoff", "end"])).toEqual({
    skills: [skills[0]],
    notices: ["warning: the skill end (/p/end/SKILL.md) is not a command: /end is already one"],
  });
});


test("discovery accepts skill aliases and project overrides without hiding same-layer conflicts", () => {
  const cwd = join(root, "work");
  const [project, projectQm, , pi, user] = skillRoots(cwd).map((entry) => entry.path);
  const winner = join(project!, "example");
  put(join(winner, "SKILL.md"), skillFile("example", "Project instructions"));
  mkdirSync(pi!, { recursive: true });
  symlinkSync(winner, join(pi!, "example"), process.platform === "win32" ? "junction" : "dir");
  put(join(user!, "example", "SKILL.md"), skillFile("example", "User instructions"));
  const conflict = join(projectQm!, "example", "SKILL.md");
  put(conflict, skillFile("example", "Different project instructions"));
  const found = discoverSkills(cwd);
  expect(found.skills.find((skill) => skill.name === "example")?.path).toBe(join(winner, "SKILL.md"));
  expect(found.notices).toEqual([
    `warning: the skill example in ${conflict} is skipped: ${join(winner, "SKILL.md")} has the same name`,
  ]);
});

// ------------------------------------------------------------ always-on (issue #101)

const found = (name: string, extra: Partial<Skill> = {}): Skill => ({
  name, description: `Use ${name}`, commandOnly: false, path: join(tmpdir(), name, "SKILL.md"), folder: join(tmpdir(), name),
  layer: "user" as const, body: `${name} body`, hash: `sha256:${name}`, ...extra,
});

test("always-on: the names in the order the setting gives, each once", () => {
  const skills = [found("ponytail"), found("tidy"), found("explain")];
  const chosen = alwaysOnSkills(skills, ["tidy", "ponytail", "tidy"]);
  expect(chosen.skills.map((s) => s.name)).toEqual(["tidy", "ponytail"]);
  expect(chosen.notices).toEqual([]);
  expect(alwaysOnSkills(skills, []).skills).toEqual([]);
});

test("always-on: a missing, turned-off, command-only or project skill is warned about and not loaded", () => {
  const skills = [found("commit", { commandOnly: true }), found("review", { layer: "project" }), found("tidy")];
  const chosen = alwaysOnSkills(skills, ["ghost", "off-one", "commit", "review", "tidy"], ["off-one"]);
  expect(chosen.skills.map((s) => s.name)).toEqual(["tidy"]);
  expect(chosen.notices).toEqual([
    "warning: skills.alwaysOn names ghost, but no skill folder has it: it is not loaded",
    "warning: skills.alwaysOn names off-one, which skills.off turns off: it is not loaded",
    `warning: skills.alwaysOn names commit, a command-only skill (${skills[0]!.path}): it is not loaded; run it as /commit`,
    `warning: skills.alwaysOn names review, but the project's skill ${skills[1]!.path} has that name: only your own skills load automatically, so it is not loaded`,
  ]);
});

test("{{skills}} never lists a skill whose body is already loaded", () => {
  const skills = [found("ponytail"), found("tidy")];
  expect(skillsText(skills, false, { loaded: [skills[0]!.path] })).toBe(`\n- tidy: Use tidy (${skills[1]!.path})\n`);
  expect(skillsText(skills, false, { loaded: skills.map((skill) => skill.path) })).toBe("");
});

test("{{skills}} by name only: no paths, and a long description cut to a short trigger", () => {
  const long = found("long", { description: "Use when the change touches the parser. " + "More words follow here. ".repeat(20) });
  const text = skillsText([found("tidy"), long], false, { names: true });
  expect(text).toStartWith("\n- tidy: Use tidy\n- long: Use when the change touches the parser.");
  expect(text).not.toContain(tmpdir());
  expect(text.split("\n")[2]!.length).toBeLessThanOrEqual(170);
});

test("read by skill name: `skill:<name>` and `skill:<name>/<file>`, otherwise nothing", () => {
  expect(readSkillName("skill:ponytail")).toEqual({ name: "ponytail", file: "SKILL.md" });
  expect(readSkillName("skill:ponytail/style/notes.md")).toEqual({ name: "ponytail", file: "style/notes.md" });
  expect(readSkillName("skills/ponytail/SKILL.md")).toBeUndefined();
  expect(readSkillName("skill:Bad Name")).toBeUndefined();
});
