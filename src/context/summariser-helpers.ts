import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import type { PreviewInput, PreviewRule, Shown } from "./preview-types.ts";

type Content = AgentToolResult<unknown>["content"];

/** A summary must be at most this share of the output, and save at least `MIN_SAVED` characters, or the output passes. */
const MAX_SHARE = 0.7;
const MIN_SAVED = 200;

export const count = (n: number, noun: string, plural = `${noun}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? noun : plural}`;

/** The text of a result's text blocks, run together as the store keeps it (preview.ts `textOf`; not imported, as preview.ts imports this file). */
export const textOf = (content: Content) => content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
export const plain = (line: string) => line.replace(ANSI, "").replace(/\r$/, "");

/** The closing line of every summary: what it is, and where the whole is, in the words of the other rules' notices. */
export const notice = (what: string, path: string) => `[Summary of ${what} The whole output is in ${path}: search it with grep, or read it.]`;

/**
 * The command a shell call ran: the shell's own call, or one made through the
 * lookup (`use_tool` with `{ name: "shell", arguments }`, ADR-0014).
 */
export function commandOf(toolName: string, args: unknown): string | undefined {
  const asked = (args ?? {}) as { command?: unknown; name?: unknown; arguments?: unknown };
  if (toolName === "use_tool" && asked.name === "shell") return commandOf("shell", asked.arguments);
  if (toolName !== "shell") return undefined;
  return typeof asked.command === "string" ? asked.command : undefined;
}

/** Steps of a command line that print nothing of their own: changing folder, setting a variable. */
const QUIET_STEP = /^(?:cd|chdir|pushd|popd|Set-Location|sl|Push-Location|Pop-Location)(?:\s|$)|^\$env:\w+\s*=|^export\s+\w+=|^set\s+\w+=/i;

/**
 * Whether `command` runs one command matching `pattern` and nothing else that
 * prints: `cd app && bun test` does, `bun run typecheck; bun test` does not,
 * since a summary of the one would hide the other's output. A pipe reshapes
 * the output, so a piped command never counts.
 */
export function runsOnly(command: string, pattern: RegExp): boolean {
  if (/(?<!\|)\|(?!\|)/.test(command)) return false;
  const steps = command
    .split(/&&|\|\||;|\r?\n/)
    .map((step) => step.trim())
    .filter(Boolean);
  const matching = steps.filter((step) => pattern.test(step));
  return matching.length === 1 && steps.every((step) => pattern.test(step) || QUIET_STEP.test(step));
}

/** A shell report (src/tools/shell.ts): the exit code, then stdout, then stderr after a `[stderr]` line. */
type Report = { exitCode: number; out: string[]; err: string[] };

/** The shell's report in `text`, its lines without colour codes or carriage returns; undefined for anything else (a job's, a timeout's). */
export function reportOf(text: string): Report | undefined {
  const first = /^Exit code: (-?\d+)\r?\n/.exec(text);
  if (!first) return undefined;
  const lines = text.slice(first[0].length).split("\n").map(plain);
  // The blank line the report puts after the exit code.
  if (lines[0] === "") lines.shift();
  if (lines.at(-1) === "") lines.pop();
  const marker = lines.indexOf("[stderr]");
  return {
    exitCode: Number(first[1]),
    out: marker === -1 ? lines : lines.slice(0, marker),
    err: marker === -1 ? [] : lines.slice(marker + 1),
  };
}

/** The rule's answer, or undefined when the summary is not worth it: over the cap, or not much shorter than the output. */
export function answer(input: PreviewInput, full: string, text: string, reason: string, summary: Record<string, unknown>): Shown | undefined {
  if (text.length > input.cap) return undefined;
  if (text.length > full.length * MAX_SHARE || full.length - text.length < MIN_SAVED) return undefined;
  const others = input.content.filter((block) => block.type !== "text");
  return { content: [{ type: "text", text }, ...others], reason, details: { summary } };
}

/** The shell's command and report for a summariser of commands matching `pattern`; undefined when this result is not one. */
export function shellRun(input: PreviewInput, pattern: RegExp): { full: string; report: Report } | undefined {
  const command = commandOf(input.toolName, input.args);
  if (command === undefined || !runsOnly(command, pattern)) return undefined;
  const full = textOf(input.content);
  const report = reportOf(full);
  return report ? { full, report } : undefined;
}
