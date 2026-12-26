/** How the page writes figures the core sends. */

import { commandWords, statements } from "../src/command-words.ts";
import { asOp } from "../src/tools/file-op.ts";

/** A whole number with separators, as the command line prints it. */
export const count = (n: number) => n.toLocaleString("en-US");

/** A share (0 to 1) as a percentage with one decimal. */
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC), as `qm sessions` prints it. */
export const when = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");

/** An ISO time as `2026-12-08 06:30` in this machine's time zone, as the app shows every time; an unreadable one as `when` gives it. */
export function localTime(iso: string | undefined): string {
  const date = iso ? new Date(iso) : undefined;
  if (!date || Number.isNaN(date.getTime())) return when(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** "today 14:20", "yesterday 09:05", else the date and time: the recent ones are told apart at a glance. */
export function dayTime(iso: string | undefined): string {
  const full = localTime(iso);
  const day = (ago: number) => { const date = new Date(); date.setDate(date.getDate() - ago); return localTime(date.toISOString()).slice(0, 10); };
  if (full.startsWith(day(0))) return "today" + full.slice(10);
  if (full.startsWith(day(1))) return "yesterday" + full.slice(10);
  return full;
}

/** An error's message, for a problem line or the page's alert. */
export const messageOf = (error: unknown) => String((error as Error)?.message ?? error);

/**
 * The call a card or prompt shows: for a `use_tool` call (ticket 02), the
 * tool it calls (`inner`) and that tool's arguments; for any other, the call as made.
 */
export function shownCall(call: { name: string; inner?: string; arguments?: unknown }): { name: string; args: unknown } {
  // A `file` call (milestone 7B) is shown as the tool its op names: a read, a write's diff, an edit's.
  if (!call.inner) return asOp(call.name, call.arguments);
  return asOp(call.inner, (call.arguments as { arguments?: unknown } | undefined)?.arguments);
}

/**
 * A command that sends its output to a file (`> out.log`, `*> $log`, `| Out-File`),
 * so nothing shows while it runs. Not `2>`: only the errors go elsewhere.
 */
const REDIRECTED = /(?:^|[^=\-\d])(?:\*|1)?>>?\s*[^\s>&|]|\|\s*(?:Out-File|Set-Content|Add-Content)\b/i;
export const redirectsOutput = (command: string) => REDIRECTED.test(command);

/** Statements that set things up rather than do the work: a variable set, a folder changed, the exit. */
const SETUP = /^(?:\$[\w:]+\s*=|cd\b|set-location\b|pushd\b|exit\b)/i;
/** Statements that only print something back, worth naming only when nothing else runs. */
const ECHO = /^(?:write-output|write-host|echo)\b/i;
/** Where a statement's output goes, and what trims it for reading: not what it does. */
const PLUMBING = [/\s+(?:\d|\*)?>>?\s*(?:&\d|\S+)/g, /\s*\|\s*(?:select-object|select|out-null|out-string|tee-object|out-file|head|tail)\b.*$/i];

/**
 * What a command does, for its card's one line: the first statement that does
 * the work, without its redirections, and how many more statements follow
 * (`$log = …; bun test *> $log; Get-Content $log -Tail 32` is `bun test`, 1 more).
 */
export function describeCommand(command: string): { main: string; more: number } {
  const all = statements(command);
  const work = all.filter((statement) => !SETUP.test(statement));
  const shown = work.filter((statement) => !ECHO.test(statement));
  const picked = shown.length > 0 ? shown : work.length > 0 ? work : all;
  if (picked.length === 0) return { main: command.trim(), more: 0 };
  const main = PLUMBING.reduce((text, pattern) => text.replace(pattern, ""), picked[0]!).trim();
  return { main: main || picked[0]!, more: picked.length - 1 };
}

/** The longest summary shown; the rest is cut. */
const SUMMARY_CHARS = 100;

/**
 * What the model says a shell call does (its `summary`, ADR-0034), on one line; undefined when it gave none.
 * Its word for it, so never shown in place of the command where the developer is asked to allow it.
 */
export function shellSummary(name: string, args: unknown): string | undefined {
  const given = name === "shell" ? (args as { summary?: unknown } | undefined)?.summary : undefined;
  if (typeof given !== "string") return undefined;
  const line = given.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return line.length > SUMMARY_CHARS ? line.slice(0, SUMMARY_CHARS).trimEnd() + "…" : line || undefined;
}

/** What a shell call does, in words: the model's when it gave them, else read from the command; undefined for a command that says it best itself. */
export function shellWords(name: string, args: unknown): string | undefined {
  const command = name === "shell" ? (args as { command?: unknown } | undefined)?.command : undefined;
  return shellSummary(name, args) ?? (typeof command === "string" ? commandWords(command) : undefined);
}

/** A token figure short enough for a table cell: 940, 12.3k, 142k, 1.2M. The exact figure goes in a title. */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 99_950) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/**
 * About how many tokens a text of `characters` is, marked as an estimate:
 * the core's local count (src/cost.ts countTokensLocally), one token per four characters.
 */
/** A number with its noun: "1 session", "2 sessions". */
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export const approxTokens = (characters: number) => `≈ ${tokens(Math.ceil(characters / 4))} tokens`;

/** How long something took: 850ms, 1.2s, 3m 5s. */
export function took(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** A cost as the core gives it (src/cost.ts `Cost`). */
export type Money = { provider: string; unit: string; amount: number; notional?: true };

const shortAmount = (amount: number) => amount === 0 ? "0" : amount >= 0.01 ? String(Number(amount.toFixed(3))) : amount.toPrecision(2);

/** The core's cost text with its six-decimal amounts as `money` writes them, so one cost reads the same everywhere. */
export const shortFigures = (text: string) => text.replace(/\b\d+\.\d{6}\b/g, (figure) => shortAmount(Number(figure)));

/**
 * A cost short enough to read at a glance: $0.046, $0.0031, 2 credits. Below a
 * cent it keeps two significant figures, so it never reads as nothing. The
 * core's full cost text (provider, every unit, markers) belongs in a title.
 */
export function money(cost: Money): string {
  const { amount, unit } = cost;
  const figure = shortAmount(amount);
  const shown = unit === "USD" ? `$${figure}` : `${figure} ${unit}`;
  return cost.notional ? `${shown} (notional)` : shown;
}

/**
 * What a thought was about, on one line: its summary's first line, markdown
 * marks taken off ("**Designing async parser**" reads "Designing async
 * parser"), cut short. Undefined for a thought with no text.
 */
export function thoughtLine(text: string): string | undefined {
  const first = text.split("\n").map((line) => line.trim()).find((line) => line !== "");
  if (!first) return undefined;
  const plain = first.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").replace(/(\*\*|__|\*|_|`)/g, "").trim();
  return plain.length > 100 ? `${plain.slice(0, 100)}…` : plain;
}

/** A layer as people read it: the code's `builtin` is "built in". */
export const layerName = (layer: string) => (layer === "builtin" ? "built in" : layer);

/** The command line's words (`warning: …`), started with a capital where the app shows them on a line of their own. */
export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
