import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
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
 * Characters, not tokens: they are exact and need no tokenizer. When this
 * fails, raise the budget on purpose, here, or trim a description or schema.
 * Raised to 3,650 in milestone eight: write and edit ask the model to read a
 * file first (the stale-file guard, 37 characters), so it reads first instead
 * of learning it from a refused call. With shell's head and tail (milestone
 * seven, 3,850) the two together measure about 3,851: 3,900.
 *
 * Raised to 4,700 in milestone ten for `delegate`, the chief's resident tool,
 * sent last (ADR-0023): 759 characters (a 337-character description, its jobs'
 * schema and three short parameter descriptions), about 190 tokens a request.
 * The set measures 4,629 with it; the rest is the usual margin.
 */
const BUDGET = 4_700;

const saved = { home: process.env.QM_HOME, agents: process.env.QM_AGENTS_HOME };
let root: string | undefined;

afterEach(() => {
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test("the default Resident Tools' definitions stay within their budget", async () => {
  const box = sandbox();
  root = dirname(box.work);
  process.env.QM_HOME = box.home;
  process.env.QM_AGENTS_HOME = box.agents;

  const preview = await previewPrompts(box.work);
  expect(preview.tools.map((tool) => tool.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "tasks", "delegate"]);
  // Without memory the memory tools are left out, and the preview says so (ADR-0016).
  expect(preview.notices).toContain(NO_MEMORY_NOTICE);
  const size = JSON.stringify(preview.tools).length;
  if (size > BUDGET) {
    throw new Error(`The default Resident Tools' definitions are ${size} characters, over the budget of ${BUDGET}: raise the budget on purpose, or trim.`);
  }
});
