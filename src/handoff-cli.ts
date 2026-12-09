import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CodexError } from "./codex.ts";
import { CopilotError } from "./copilot.ts";
import { GatewayError, isProvider, PROVIDERS, type ProviderName } from "./gateway.ts";
import type { Handoff } from "./handoff.ts";
import type { LineReader } from "./input.ts";
import { listModels, type ListedModel } from "./model-list.ts";
import { isPermissionLevel, PERMISSION_LEVELS, type PermissionLevel } from "./permissions.ts";

/**
 * `qm run`'s side of starting from a Handoff (ticket 04): showing it, the
 * `[s]tart · [e]dit · [q]uit` choice, editing in `$EDITOR`, and the start
 * settings. Questions go to stdout and are answered one line each from the
 * session's `LineReader`; notes go to stderr. Input ending is quit.
 */

/** The Handoff as it would be sent, between markers, on stdout; a rule-built one says so. */
export function showHandoff(text: string, ruleBuilt = false): void {
  process.stdout.write(`\n--- Handoff${ruleBuilt ? " (rule-built)" : ""} ---\n${text}\n---\n`);
}

/** `[s]tart · [e]dit · [q]uit`, asked until answered. Input ending is quit. */
export async function chooseStart(input: LineReader): Promise<"start" | "edit" | "quit"> {
  while (true) {
    process.stdout.write("\n[s]tart · [e]dit · [q]uit ");
    const answer = (await input.next())?.trim().toLowerCase();
    if (answer === undefined || answer === "q" || answer === "quit") return "quit";
    if (answer === "s" || answer === "start") return "start";
    if (answer === "e" || answer === "edit") return "edit";
  }
}

/**
 * Edit text in the developer's editor: `$EDITOR` (a command, with arguments
 * if it has them), or Notepad when it is unset. The text goes to a temporary
 * file, which is read back once the editor exits and then removed. When the
 * editor cannot run, fails, or leaves the file empty, the text is unchanged
 * and stderr says why.
 */
export async function editText(text: string): Promise<string> {
  const editor = process.env.EDITOR?.trim() || "notepad";
  const folder = mkdtempSync(join(tmpdir(), "qm-handoff-"));
  const file = join(folder, "handoff.md");
  try {
    writeFileSync(file, text + "\n");
    let code;
    try {
      code = await Bun.spawn([...commandWords(editor), file], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
    } catch (error) {
      console.error(`qm: could not run the editor (${editor}): ${(error as Error).message}. The Handoff is unchanged.`);
      return text;
    }
    if (code !== 0) {
      console.error(`qm: the editor (${editor}) exited with code ${code}. The Handoff is unchanged.`);
      return text;
    }
    // Notepad may add a byte-order mark and Windows line endings.
    const edited = readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
    if (!edited) {
      console.error("qm: the edited Handoff is empty. The Handoff is unchanged.");
      return text;
    }
    return edited;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A command line split into words, as a shell would for plain and quoted words: `"C:\Program Files\x.exe" --wait`. */
function commandWords(command: string): string[] {
  return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
}

/** An answer taken (`ok`), or why it is asked again. */
type Checked<T> = { ok: T } | { again: string };

/** What the developer chose for the new session. */
export type StartSettings = { provider: ProviderName; model: string; cwd: string; permissionLevel: PermissionLevel };

/**
 * Ask for the new session's provider, model, folder and permission level,
 * each defaulting to the old session's (an empty answer keeps it). The
 * models are listed with their context limits, from the same sources as
 * `qm models` (`listModels`). A provider whose models cannot be listed (no
 * login) or an unknown answer is asked again. Undefined when input ends.
 */
export async function chooseSettings(handoff: Handoff, input: LineReader): Promise<StartSettings | undefined> {
  /**
   * Ask until `check` takes the answer (an empty one is `fallback`, when there
   * is one). `check` returns the value, or a note for stderr to ask again.
   * Undefined when input ends.
   */
  async function askUntil<T>(question: string, fallback: string | undefined, check: (answer: string) => Promise<Checked<T>>) {
    while (true) {
      process.stdout.write(fallback === undefined ? `${question}: ` : `${question} [${fallback}]: `);
      const line = await input.next();
      if (line === undefined) return undefined;
      const answer = line.trim() || fallback;
      const checked = answer === undefined ? { again: "give an answer." } : await check(answer);
      if ("ok" in checked) return checked.ok;
      console.error(`qm: ${checked.again}`);
    }
  }

  const listed = await askUntil(`Provider (${PROVIDERS.join(", ")})`, handoff.provider, async (answer) => {
    if (!isProvider(answer)) return { again: `unknown provider "${answer}". Known: ${PROVIDERS.join(", ")}` };
    try {
      return { ok: { provider: answer, models: await listModels(answer) } };
    } catch (error) {
      if (!(error instanceof GatewayError || error instanceof CopilotError || error instanceof CodexError)) throw error;
      return { again: error.message };
    }
  });
  if (!listed) return undefined;
  const { provider, models } = listed;
  process.stdout.write(`\n${formatModels(provider, models)}\n`);

  // The old model stays the default on its own provider, even when the listing leaves it out.
  const sameProvider = provider === handoff.provider;
  const model = await askUntil("Model", sameProvider ? handoff.model : models[0]?.id, async (answer) =>
    models.some((m) => m.id === answer) || (sameProvider && answer === handoff.model)
      ? { ok: answer }
      : { again: `${provider} does not list the model "${answer}".` },
  );
  if (model === undefined) return undefined;

  const cwd = await askUntil("Folder", handoff.cwd, async (answer) => {
    const folder = resolve(process.cwd(), answer);
    return existsSync(folder) && statSync(folder).isDirectory() ? { ok: folder } : { again: `no such folder: ${folder}` };
  });
  if (cwd === undefined) return undefined;

  const permissionLevel = await askUntil(`Permission level (${PERMISSION_LEVELS.join(", ")})`, handoff.permissionLevel, async (answer) =>
    isPermissionLevel(answer) ? { ok: answer } : { again: `unknown permission level "${answer}". Known: ${PERMISSION_LEVELS.join(", ")}` },
  );
  if (permissionLevel === undefined) return undefined;

  return { provider, model, cwd, permissionLevel };
}

/** A provider's models, one a line, with the context limit a session on each would measure against. */
function formatModels(provider: ProviderName, models: ListedModel[]): string {
  const width = Math.max(0, ...models.map((m) => m.id.length));
  const lines = models.map((m) => `  ${m.id.padEnd(width)}  ${m.contextLimit ? m.contextLimit.tokens.toLocaleString("en-US") : "unknown"}`);
  return `Models for ${provider}, with their context limits in tokens:\n${lines.join("\n")}\n`;
}
