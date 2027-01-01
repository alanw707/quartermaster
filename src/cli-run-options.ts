import { parseArgs } from "node:util";
import { isProvider, PROVIDERS } from "./providers.ts";
import { isBot } from "./bots.ts";
import type { LineReader } from "./input.ts";
import type { HandoffRequest } from "./handoff.ts";
import { goalTokens } from "./goal-cli.ts";
import { fail } from "./cli-fail.ts";

export function requireProvider(name: string | undefined) {
  if (!name) fail(`name a provider: ${PROVIDERS.join(", ")}`);
  if (!isProvider(name)) fail(`unknown provider "${name}". Known: ${PROVIDERS.join(", ")}`);
  return name;
}

export function runOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      provider: { type: "string" },
      model: { type: "string" },
      "tool-output-cap": { type: "string" },
      bot: { type: "string" },
      permissions: { type: "string" },
      from: { type: "string" },
      continue: { type: "string" },
      goal: { type: "string" },
      "goal-tokens": { type: "string" },
    },
  });
  const goalLimit = goalTokens(values["goal-tokens"]);
  if (goalLimit === "invalid") fail("--goal-tokens takes a whole number of tokens above zero");
  if (values.goal !== undefined && !values.goal.trim()) fail("--goal takes the objective to pursue");
  if (goalLimit !== undefined && values.goal === undefined) fail("--goal-tokens sets the budget of a --goal");
  const capText = values["tool-output-cap"];
  const toolOutputCap = capText === undefined ? undefined : Number(capText);
  if (toolOutputCap !== undefined && !(Number.isInteger(toolOutputCap) && toolOutputCap > 0)) {
    fail("--tool-output-cap takes a whole number of characters above zero");
  }
  const bot = values.bot;
  if (bot !== undefined && !isBot(bot)) fail("--bot requires quartermaster, lookout, caretaker or scribe");
  if (bot && (values.from !== undefined || values.continue !== undefined)) fail("Choose a bot only for a new session.");
  return { values, bot, goalLimit, capText, toolOutputCap };
}

/** Why `/handoff` drafted nothing, as `qm run` says it. */
export const NO_HANDOFF: Record<Exclude<HandoffRequest, { ok: true }>["reason"], string> = {
  failed: "the drafting request failed",
  interrupted: "the drafting turn was interrupted",
  no_text: "the reply had no text",
};

/**
 * After a drafting request failed (not at the context limit), with its retries, or its reply had no text:
 * `[r]etry drafting · [b]uild by fixed rules`. Input ending is undefined: no Handoff.
 */
export async function chooseAfterFailure(input: LineReader): Promise<"retry" | "rules" | undefined> {
  while (true) {
    process.stdout.write("\n[r]etry drafting · [b]uild by fixed rules ");
    const answer = (await input.next())?.trim().toLowerCase();
    if (answer === undefined) return undefined;
    if (answer === "r" || answer === "retry") return "retry";
    if (answer === "b" || answer === "build") return "rules";
  }
}
