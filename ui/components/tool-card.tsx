/**
 * A tool call as a card (ticket 09): collapsible, headed by the tool and what
 * it worked on, with what matters for that tool inside and its full output a
 * click away.
 *
 * - `edit`: the file and a line diff of the text replaced.
 * - `write`: the file and a line diff against what it held before (all added
 *   for a new file), from the `previous` the core carries.
 * - `shell`: the command, its exit code and the start of its output.
 * - `read`, `grep`, `find`, `ls`: what they looked at.
 * - Any other tool (milestone five's): its arguments as formatted JSON.
 */
import { count } from "../format.ts";
import { diffCounts, LineDiff } from "./diff.tsx";
import { progress, TaskItems, tasksOf } from "./task-list.tsx";

/** What a `write`'s file held before it, as the core carries it (src/tools/previous.ts). */
export type PreviousContent = null | { text: string } | { omitted: "too_large"; chars?: number; bytes?: number };

/** A tool call's result, as the exchange's `tool_result` item has it. */
export type ToolResult = { name: string; text: string; isError: boolean };

type Args = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const argsOf = (args: unknown): Args => (typeof args === "object" && args !== null ? (args as Args) : {});

/** Lines of a shell's output shown in its card before the full output. */
const OUTPUT_LINES = 20;

/** A shell result's text, split into its exit code and the output after it (src/tools/shell.ts writes "Exit code: N" first). */
export function shellOutput(text: string): { exitCode?: number; output: string } {
  const match = /^Exit code: (-?\d+)\n\n?/.exec(text);
  if (!match) return { output: text };
  return { exitCode: Number(match[1]), output: text.slice(match[0].length) };
}

/** The diff a write or an edit makes, for its card and its permission prompt. */
export function ChangeDiff({ name, args, previous }: { name: string; args: unknown; previous?: PreviousContent }) {
  const a = argsOf(args);
  if (name === "edit") return <LineDiff before={str(a.oldText) ?? ""} after={str(a.newText) ?? ""} />;
  const content = str(a.content) ?? "";
  if (previous === null) return <LineDiff before="" after={content} numbered />;
  if (previous && "text" in previous) return <LineDiff before={previous.text} after={content} numbered />;
  // The old content was too large to carry, or is not known (a record from before ticket 09): the new content alone.
  const why =
    previous === undefined
      ? "What the file held before is not known; the content written:"
      : `The file held ${previous.chars !== undefined ? `${count(previous.chars)} characters` : `${count(previous.bytes ?? 0)} bytes`}, too large to compare; the content written:`;
  return (
    <>
      <p class="note">{why}</p>
      <pre class="written">{content}</pre>
    </>
  );
}

/** "+3 -1" for a write or an edit, when there is something to count against. */
function changeCounts(name: string, args: Args, previous?: PreviousContent): string | undefined {
  if (name === "edit") return diffCounts(str(args.oldText) ?? "", str(args.newText) ?? "");
  if (previous === null) return diffCounts("", str(args.content) ?? "");
  if (previous && "text" in previous) return diffCounts(previous.text, str(args.content) ?? "");
  return undefined;
}

/** What the card's heading says the call worked on. */
function subject(name: string, args: Args): string | undefined {
  switch (name) {
    case "read":
    case "write":
    case "edit":
      return str(args.path);
    case "shell":
      return str(args.command)?.split("\n")[0];
    case "grep": {
      const where = [str(args.path), str(args.glob)].filter(Boolean).join(", ");
      return `/${str(args.pattern) ?? ""}/${where ? ` in ${where}` : ""}`;
    }
    case "find":
      return `${str(args.pattern) ?? ""}${str(args.path) ? ` in ${str(args.path)}` : ""}`;
    case "ls":
      return str(args.path) || ".";
    case "tasks": {
      const tasks = tasksOf(args);
      return tasks ? progress(tasks) : undefined;
    }
    default:
      return undefined;
  }
}

/** The tool's own part of the card, between its heading and its full output. */
function Body({ name, args, previous, result, live }: { name: string; args: Args; previous?: PreviousContent; result?: ToolResult; live?: string }) {
  switch (name) {
    case "write":
    case "edit":
      return <ChangeDiff name={name} args={args} previous={previous} />;
    case "shell": {
      const output = result && !result.isError ? shellOutput(result.text).output : undefined;
      // Windows programs end lines with CRLF.
      const lines = output?.split(/\r?\n/) ?? [];
      if (lines.at(-1) === "") lines.pop();
      // Still running: the end of what it has printed so far, where the newest lines are.
      const latest = result ? [] : (live ?? "").split(/\r?\n/);
      if (latest.at(-1) === "") latest.pop();
      return (
        <>
          <pre class="command">{str(args.command) ?? ""}</pre>
          {latest.length > 0 && <pre class="output live">{latest.slice(-OUTPUT_LINES).join("\n")}</pre>}
          {output !== undefined && (
            <pre class="output">
              {lines.slice(0, OUTPUT_LINES).join("\n")}
              {lines.length > OUTPUT_LINES && `\n… ${lines.length - OUTPUT_LINES} more lines in the full output`}
            </pre>
          )}
        </>
      );
    }
    case "read":
    case "grep":
    case "find":
    case "ls":
      // The heading says what was looked at; what was found is the full output.
      return null;
    case "tasks": {
      // The task list (ticket 07): the list as the call set it.
      const tasks = tasksOf(args);
      if (tasks) return <TaskItems tasks={tasks} />;
      return <pre class="arguments">{JSON.stringify(args, null, 2)}</pre>;
    }
    default:
      return <pre class="arguments">{JSON.stringify(args, null, 2)}</pre>;
  }
}

/** What the heading says of the outcome: the exit code, the lines changed, an error, that it is running, or that it has not run yet. */
function status(name: string, args: Args, previous: PreviousContent | undefined, result: ToolResult | undefined, running: boolean): string | undefined {
  if (!result) return running ? "running" : "not run yet";
  if (result.isError) return "error";
  if (name === "shell") {
    const { exitCode } = shellOutput(result.text);
    return exitCode === undefined ? undefined : `exit ${exitCode}`;
  }
  if (name === "write" || name === "edit") return changeCounts(name, args, previous);
  // The heading already says how far along the list is.
  if (name === "tasks") return undefined;
  const lines = result.text.split("\n").filter((line) => line !== "").length;
  return `${count(lines)} line${lines === 1 ? "" : "s"}`;
}

/** The full output of a call, a click away. */
export function FullOutput({ result }: { result: ToolResult }) {
  return (
    <details class={`result${result.isError ? " failed" : ""}`}>
      <summary>{`${result.name} result${result.isError ? " (error)" : ""}: ${count(result.text.length)} characters`}</summary>
      <pre>{result.text}</pre>
    </details>
  );
}

/** `running`: the call was let through and has no result yet (a live session's running turn). `live`: what it has printed lately. */
export function ToolCard({ name, args, previous, result, running = false, live }: { name: string; args: unknown; previous?: PreviousContent; result?: ToolResult; running?: boolean; live?: string }) {
  const a = argsOf(args);
  const about = subject(name, a);
  const state = status(name, a, previous, result, running);
  const failed = result?.isError || (name === "shell" && result && (shellOutput(result.text).exitCode ?? 0) !== 0);
  return (
    <details class={`item tool card${failed ? " failed" : ""}`} data-tool={name} open>
      <summary>
        <span class="tool-name">{name}</span>
        {about !== undefined && <code class="subject">{about}</code>}
        {state && <span class="status">{state}</span>}
      </summary>
      <Body name={name} args={a} previous={previous} result={result} live={live} />
      {result && <FullOutput result={result} />}
    </details>
  );
}

