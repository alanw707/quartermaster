import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { dirname, join } from "node:path";
import { NO_MEMORY_NOTICE, previewPrompts } from "../src/prompt-preview.ts";
import { sandbox } from "./harness.ts";

/**
 * The Resident Tools' budget (ADR-0016): every request carries each Resident
 * Tool's definition, so the default set's size is pinned here. A new session
 * in a folder without memory, with the built-in settings, sends read, write,
 * edit, shell, grep, find, ls and tasks: 3,264 characters of JSON at 0.2.2
 * (about 816 tokens), and the budget leaves about 10% over that.
 *
 * Raised to 3,850 for the shell tool's `head` and `tail` (milestone seven,
 * ticket 04): 214 characters, about 54 tokens a request, which one tail call
 * on a test run saves many times over. 3,816 characters with them.
 *
 * Raised to 4,000 for `read`'s `offset` and `limit` (milestone seven, ticket
 * 06): 168 characters, about 42 tokens a request. With them a large file is
 * answered by an outline and the range that matters, not by its first 30,000
 * characters. 3,984 characters with them.
 *
 * Raised to 4,450 for the `job` tool (milestone seven, ticket 05): about 420
 * characters, 105 tokens a request. With it a command past its timeout runs
 * on instead of being stopped and run again from the start.
 *
 * Characters, not tokens: they are exact and need no tokenizer. When this
 * fails, raise the budget on purpose, here, or trim a description or schema.
 * Raised to 3,650 in milestone eight: write and edit ask the model to read a
 * file first (the stale-file guard, 37 characters), so it reads first instead
 * of learning it from a refused call. With shell's head and tail (milestone
 * seven, 3,850) the two together measure about 3,851: 3,900. With milestone
 * seven's read ranges and `job` (4,450 alone), the definitions measure 4,469: 4,500.
 *
 * Raised in milestone ten for `delegate`, the chief's resident tool, sent
 * last (ADR-0023): 759 characters (a 337-character description, its jobs'
 * schema and three short parameter descriptions), about 190 tokens a request.
 * With `job` and `delegate` both, the set measures 5,228: 5,300.
 *
 * Raised again in milestone ten (tickets 03 and 04) for writing jobs and their limits: `access` "write",
 * `files`, `timeLimitMinutes` and `tokenLimit`, and two sentences of description saying a write job works
 * in its own worktree and reports its diff and checks: 453 characters, about 113 tokens a request. The set
 * measures 5,681: 5,750.
 *
 * Raised again for `web_search` (ADR-0031): 323 characters, about 81 tokens a request, so a session can look
 * up what its files cannot tell without the developer setting anything up. The set measures 5,823: 5,850.
 *
 * Raised again for the shell tool's `summary` (ADR-0034): 154 characters, about 38 tokens a request, so the
 * app can say what a command does and not only show it. The set measures 5,964: 6,000.
 * Raised for 0.6.0's agents (the `agent` parameter and how to choose): 6,581 with ten specialists and optional job titles and steps
 * within the limit of 6,700, and 8,800 in a TypeScript folder.
 */
const BUDGET = 6_700;

const saved = {
  home: process.env.QM_HOME,
  agents: process.env.QM_AGENTS_HOME,
  copilot: process.env.QM_COPILOT_HOME,
  pi: process.env.QM_PI_HOME,
};
let root: string | undefined;

afterEach(() => {
  for (const [key, value] of [
    ["QM_HOME", saved.home],
    ["QM_AGENTS_HOME", saved.agents],
    ["QM_COPILOT_HOME", saved.copilot],
    ["QM_PI_HOME", saved.pi],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function isolateBox(box: ReturnType<typeof sandbox>, rootDir: string) {
  process.env.QM_HOME = box.home;
  process.env.QM_AGENTS_HOME = box.agents;
  process.env.QM_COPILOT_HOME = join(rootDir, "copilot");
  process.env.QM_PI_HOME = join(rootDir, "pi");
}

test("the default Resident Tools' definitions stay within their budget", async () => {
  const box = sandbox();
  root = dirname(box.work);
  isolateBox(box, root);

  const preview = await previewPrompts(box.work);
  expect(preview.tools.map((tool) => tool.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]);
  // Without memory the memory tools are left out, and the preview says so (ADR-0016).
  expect(preview.notices).toContain(NO_MEMORY_NOTICE);
  const size = JSON.stringify(preview.tools).length;
  if (size > BUDGET) {
    throw new Error(`The default Resident Tools' definitions are ${size} characters, over the budget of ${BUDGET}: raise the budget on purpose, or trim.`);
  }
});

/**
 * A TypeScript folder (milestone eleven; ADR-0025) adds the four code tools right before `delegate`:
 * definition, references, diagnostics and rename, short descriptions (183 to 202 characters) and
 * positions given as line and column or a symbol's name: 2,109 characters, about 527 tokens a request,
 * paid only where the folder holds TypeScript. The set measures 8,086: 8,150, with `web_search` and shell's `summary`. The default set's budget
 * above is unchanged: the default folder holds no TypeScript.
 */
const TYPESCRIPT_BUDGET = 8_800;

test("in a TypeScript folder the Resident Tools, the code tools with them, stay within their budget", async () => {
  const box = sandbox();
  root = dirname(box.work);
  isolateBox(box, root);
  writeFileSync(join(box.work, "tsconfig.json"), "{}\n");

  const preview = await previewPrompts(box.work);
  expect(preview.tools.map((tool) => tool.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "definition", "references", "diagnostics", "rename", "web_search", "delegate"]);
  const size = JSON.stringify(preview.tools).length;
  if (size > TYPESCRIPT_BUDGET) {
    throw new Error(`In a TypeScript folder the Resident Tools' definitions are ${size} characters, over the budget of ${TYPESCRIPT_BUDGET}: raise the budget on purpose, or trim.`);
  }
});

/**
 * The tool-interface comparison's arms (milestone 7B, ticket 05; `tools.interface`), measured as the default set
 * is, for the report. Today's tools are the `default` arm, held to the budget above. `short` describes the same
 * tools in a sentence or two (`prompts/tools/short/`), schemas unchanged; `file` sends one `file` tool in place of
 * read, write and edit. Measured when written, in a folder without memory or TypeScript:
 *
 *   default  6,581 characters (read, write and edit 1,283)
 *   short    5,974 (read, write and edit 1,179): 607 fewer, about 152 tokens a request
 *   file     6,376 (file 1,078): 205 fewer, about 51 tokens a request
 *
 * Pinned exactly, so a change to an arm's definitions is a change to the comparison, made on purpose.
 */
const ARMS = {
  default: { size: 6_581, plainSize: 5_926, names: ["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"] },
  short: { size: 5_974, plainSize: 5_335, names: ["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"] },
  file: { size: 6_376, plainSize: 5_721, names: ["file", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"] },
} as const;

for (const [arm, { size, plainSize, names }] of Object.entries(ARMS)) {
  test(`the ${arm} tool interface's definitions measure ${size.toLocaleString("en-US")} characters`, async () => {
    const box = sandbox();
    root = dirname(box.work);
    isolateBox(box, root);
    mkdirSync(box.home, { recursive: true });
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { interface: arm } }));

    const preview = await previewPrompts(box.work);
    expect(preview.tools.map((tool) => tool.name)).toEqual([...names]);
    const description = preview.tools.find(tool => tool.name === "delegate")!.description;
    expect(description).toContain("before acceptance");
    const job = (preview.tools.find(tool => tool.name === "delegate")!.parameters as any).properties.jobs.items;
    expect(job.properties.title.type).toBe("string");
    expect(job.properties.steps.maxItems).toBe(5);
    expect(job.required).not.toContain("title");
    expect(job.required).not.toContain("steps");
    expect(description).toContain("original worker");
    expect(description).toContain("permissions");
    expect(description).toContain("model");
    expect(description).not.toContain("{{");
    expect(JSON.stringify(preview.tools).length).toBe(size);
    expect(size).toBeLessThanOrEqual(BUDGET);

    writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { interface: arm }, agents: { enabled: false } }));
    const plain = await previewPrompts(box.work);
    const delegate = plain.tools.find(tool => tool.name === "delegate")!;
    expect(delegate.description).not.toContain("original worker");
    expect(delegate.description).not.toContain("{{");
    expect(JSON.stringify(delegate.parameters)).not.toContain('"agent"');
    expect(JSON.stringify(plain.tools).length).toBe(plainSize);
  });
}

test("built-in desktop prompt stays within 270 o200k tokens with project rules and searchable memory", async () => {
  const box = sandbox();
  root = dirname(box.work);
  process.env.QM_HOME = box.home;
  process.env.QM_AGENTS_HOME = box.agents;
  process.env.QM_COPILOT_HOME = join(root, "copilot");
  process.env.QM_PI_HOME = join(root, "pi");
  const rules = readFileSync(join(import.meta.dir, "../AGENTS.md"), "utf8").trim();
  writeFileSync(join(box.work, "AGENTS.md"), rules);
  mkdirSync(join(box.work, ".git"), { recursive: true });
  writeFileSync(join(box.work, ".git/HEAD"), "ref: refs/heads/qm/473450\n");
  mkdirSync(join(box.home, "memory"), { recursive: true });
  writeFileSync(join(box.home, "memory/example-123456.md"),
    "---\ndescription: Clear completed lists\ntype: feedback\ncreated: 2026-12-11\n---\nOnly recall this when relevant.");
  const preview = await previewPrompts(box.work, new Date("2026-12-13T12:00:00"), true);
  expect(preview.systemPrompt).toContain(rules);
  expect(preview.systemPrompt).not.toMatch(/full (test )?suite|minutes/i);
  expect(preview.systemPrompt).toContain(`Repo: ${box.work} (branch: qm/473450)`);
  expect(preview.systemPrompt).not.toContain("Clear completed lists");
  expect(preview.tools.map(t => t.name)).toContain("memory_search");
  expect(preview.memory.index).toEqual([]);
  // Normalize machine-specific paths and OS builds only in the budget fixture.
  const prompt = preview.systemPrompt.replace(box.work, String.raw`C:\Users\example\.quartermaster\worktrees\quartermaster-473450`)
    .replace(preview.environment.os!, "Windows 11 Pro (10.0.26300)");
  expect(encode(prompt).length).toBeLessThanOrEqual(270);
});
