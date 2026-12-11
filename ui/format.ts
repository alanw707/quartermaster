/** How the page writes figures the core sends. */

/** A whole number with separators, as the command line prints it. */
export const count = (n: number) => n.toLocaleString("en-US");

/** A share (0 to 1) as a percentage with one decimal. */
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC), as `qm sessions` prints it. */
export const when = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");

/** An error's message, for a problem line or the page's alert. */
export const messageOf = (error: unknown) => String((error as Error)?.message ?? error);

/**
 * The call a card or prompt shows: for a `use_tool` call (ticket 02), the
 * tool it calls (`inner`) and that tool's arguments; for any other, the call as made.
 */
export function shownCall(call: { name: string; inner?: string; arguments?: unknown }): { name: string; args: unknown } {
  if (!call.inner) return { name: call.name, args: call.arguments };
  return { name: call.inner, args: (call.arguments as { arguments?: unknown } | undefined)?.arguments };
}

/**
 * A command that sends its output to a file (`> out.log`, `*> $log`, `| Out-File`),
 * so nothing shows while it runs. Not `2>`: only the errors go elsewhere.
 */
const REDIRECTED = /(?:^|[^=\-\d])(?:\*|1)?>>?\s*[^\s>&|]|\|\s*(?:Out-File|Set-Content|Add-Content)\b/i;
export const redirectsOutput = (command: string) => REDIRECTED.test(command);

/** A command split into its statements at `;`, `&&`, `||` and line breaks, outside quotes. */
function statements(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      current += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    const pair = command.slice(i, i + 2);
    if (pair === "&&" || pair === "||" || ch === ";" || ch === "\n") {
      out.push(current);
      current = "";
      if (pair === "&&" || pair === "||") i++;
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((statement) => statement.trim()).filter((statement) => statement !== "");
}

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
