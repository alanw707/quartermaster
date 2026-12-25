/**
 * A tool call as a card (ticket 09): one quiet line, the tool, what it worked
 * on and how it went, opened with a click to show what matters for that tool
 * and its full output. Every card starts closed, a failed one too, marked red
 * with its status ("exit 2", "error"); a command still running
 * shows its latest few lines under the line (milestone six).
 *
 * - `edit`: the file and a line diff of the text replaced.
 * - `write`: the file and a line diff against what it held before (all added
 *   for a new file), from the `previous` the core carries.
 * - `shell`: the command, its exit code and the start of its output.
 * - `read`, `grep`, `find`, `ls`: what they looked at.
 * - Any other tool (milestone five's): its arguments as formatted JSON.
 */
import type { BackgroundJob } from "../../src/job-display.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { approxTokens, count, describeCommand, plural, redirectsOutput, shellWords } from "../format.ts";
import { autoCollapseOutput, details, isDetailsKey, resetDetails, toggleDetails } from "../state/details.ts";
import { failed as failedCall, foundNothing, shellOutput } from "../state/exploration.ts";
import { changesNothing, noChangeWords } from "../state/no-change.ts";
import { diffCounts, LineDiff } from "./diff.tsx";
import { progress, TaskItems, tasksOf } from "./task-list.tsx";
import { currentSessionId } from "../state/route.ts";
import { delegateRows, DelegateWorkers } from "./workers.tsx";
import { showMarks } from "../state/appearance.ts";

/** What a `write`'s file held before it, as the core carries it (src/tools/previous.ts). */
export type PreviousContent = null | { text: string } | { omitted: "too_large"; chars?: number; bytes?: number };

/** A tool call's result, as the exchange's `tool_result` item has it. */
export type ToolResult = { name: string; text: string; isError: boolean; backgroundJob?: BackgroundJob };

type Args = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const argsOf = (args: unknown): Args => (typeof args === "object" && args !== null ? (args as Args) : {});

/** Lines of a shell's output shown in its opened card before the full output. */
const OUTPUT_LINES = 20;

export function jobId(args: unknown): number | undefined {
  const { id } = argsOf(args);
  return typeof id === "number" && Number.isSafeInteger(id) ? id : undefined;
}

export { shellOutput };

/** Ctrl+O in a session view: every card shown or hidden; the view opens with them hidden. The browser's Open File is prevented. */
export function useDetailsKey(): void {
  useEffect(() => {
    resetDetails();
    const onKey = (event: KeyboardEvent) => {
      if (!isDetailsKey(event)) return;
      event.preventDefault();
      toggleDetails();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * Whether a card (or an Explored row) is open: closed at first, unless Ctrl+O has every
 * card shown; each Ctrl+O sets it again, and a click changes this one only (milestone six).
 */
export function useOpen(): [boolean, (event: Event) => void] {
  const { shown, seq } = details.value;
  // A passive mount effect can run after the first toggle and close a new
  // card again. Keep the reader's choice until a newer global command.
  const [choice, setChoice] = useState<{ seq: number; open: boolean }>();
  const open = choice?.seq === seq ? choice.open : shown;
  return [open, (event) => setChoice({ seq, open: (event.currentTarget as HTMLDetailsElement).open })];
}

/** The diff a write or an edit makes, for its card and its permission prompt. */
export function ChangeDiff({ name, args, previous }: { name: string; args: unknown; previous?: PreviousContent }) {
  const a = argsOf(args);
  // Nothing would change: said in words, not as a diff of unchanged lines.
  if (changesNothing(name, a, previous)) return <p class="note no-change">{noChangeWords(name)}</p>;
  if (name === "edit" && a.range !== undefined) return <p class="note">Unresolved edit range</p>;
  if (name === "edit") return <LineDiff before={str(a.oldText) ?? ""} after={str(a.newText) ?? ""} />;
  const content = str(a.content) ?? "";
  if (previous === null) return <LineDiff before="" after={content} numbered />;
  if (previous && "text" in previous) return <LineDiff before={previous.text} after={content} numbered />;
  // The old content was too large to carry, or is not known (a record from before ticket 09): the new content alone.
  const why =
    previous === undefined
      ? "What the file held before is not known; the content written:"
      : `The file held ${approxTokens(previous.chars ?? previous.bytes ?? 0)}, too large to compare; the content written:`;
  return (
    <>
      <p class="note">{why}</p>
      <pre class="written" tabIndex={0}>{content}</pre>
    </>
  );
}

/** "+3 -1" for a write or an edit, when there is something to count against. */
function changeCounts(name: string, args: Args, previous?: PreviousContent): string | undefined {
  if (changesNothing(name, args, previous)) return "no change";
  if (name === "edit" && args.range !== undefined) return undefined;
  if (name === "edit") return diffCounts(str(args.oldText) ?? "", str(args.newText) ?? "");
  if (previous === null) return diffCounts("", str(args.content) ?? "");
  if (previous && "text" in previous) return diffCounts(previous.text, str(args.content) ?? "");
  return undefined;
}

/**
 * What the card's line says the call does, in a word: "Ran", "Read", "Edited" once it is done;
 * "Running", "Reading", "Editing" while it runs; "Run", "Read", "Edit" when it does neither (it
 * waits for an answer, or was stopped). A tool without a verb of its own (an extension's, an MCP
 * server's) is named as it is.
 */
type Stage = "done" | "running" | "asked";
function verb(name: string, previous: PreviousContent | undefined, stage: Stage): string {
  const pick = (past: string, now: string, asked: string) => (stage === "done" ? past : stage === "running" ? now : asked);
  switch (name) {
    case "shell":
      return pick("Ran", "Running", "Run");
    case "read":
      return pick("Read", "Reading", "Read");
    case "edit":
      return pick("Edited", "Editing", "Edit");
    case "write":
      return previous === null ? pick("Created", "Creating", "Create") : pick("Wrote", "Writing", "Write");
    case "grep":
      return pick("Searched", "Searching", "Search");
    case "web_search":
      return pick("Searched the web for", "Searching the web for", "Search the web for");
    case "find":
      return pick("Looked for", "Looking for", "Look for");
    case "ls":
      return pick("Listed", "Listing", "List");
    case "tasks":
      return "Plan";
    case "job":
      return pick("Checked job", "Checking job", "Check job");
    case "delegate":
      return pick("Delegated", "Delegating", "Delegate");
    default:
      return name;
  }
}

/** What the card's line says the call worked on. */
function subject(name: string, args: Args): string | undefined {
  switch (name) {
    case "read":
    case "write":
    case "edit":
      return str(args.path);
    case "shell": {
      // The statement that does the work; the whole command is on hover and inside.
      const command = str(args.command);
      return command === undefined ? undefined : describeCommand(command).main;
    }
    case "grep": {
      const where = [str(args.path), str(args.glob)].filter(Boolean).join(", ");
      return `/${str(args.pattern) ?? ""}/${where ? ` in ${where}` : ""}`;
    }
    case "web_search":
      return str(args.query)?.split("\n")[0];
    case "find":
      return `${str(args.pattern) ?? ""}${str(args.path) ? ` in ${str(args.path)}` : ""}`;
    case "ls":
      return str(args.path) || ".";
    case "tasks": {
      // How far along the list is, and what is being worked on.
      const tasks = tasksOf(args);
      const current = tasks?.find((task) => task.status === "in_progress");
      return tasks ? `${progress(tasks)}${current ? ` · ${current.content}` : ""}` : undefined;
    }
    case "delegate": {
      const count = Array.isArray(args.jobs) ? args.jobs.length : 0;
      return count ? `${count} ${count === 1 ? "job" : "jobs"}` : undefined;
    }
    default: {
      // A tool Quartermaster does not know: its first short text argument says most.
      const first = Object.values(args).find((value): value is string => typeof value === "string" && value.trim() !== "");
      return first?.split("\n")[0];
    }
  }
}

/** What a call worked on, as its card's line says it (the Explored row lists these). */
/** Whether a call failed, as its card marks it: also a background job that ended with an exit code other than 0. */
export const callFailed = (name: string, args: unknown, result: ToolResult | undefined) =>
  failedCall(name, argsOf(args), result) || (name === "job" && (result?.backgroundJob?.exitCode ?? 0) !== 0);

export const callSubject = (name: string, args: unknown) => shellWords(name, args) ?? subject(name, argsOf(args));

/**
 * A finished call in a few words, as its card's line reads: "Read notes.txt",
 * "Ran bun test". The Inspector says with it what a reply asked for.
 */
export function callLine(name: string, args: unknown): string {
  const about = subject(name, (typeof args === "object" && args !== null ? args : {}) as Args);
  return about ? `${verb(name, undefined, "done")} ${about}` : verb(name, undefined, "done");
}

// PowerShell colors diagnostics with ANSI SGR. Strip styling in previews only;
// leave the raw record and full output untouched.
function previewText(text: string) {
  return text.replace(/\x1b\[[0-9;:]*m/g, "");
}

/** The tool's own part of the card, between its heading and its full output. */
function Body({ name, args, previous, result }: { name: string; args: Args; previous?: PreviousContent; result?: ToolResult }) {
  switch (name) {
    case "write":
    case "edit":
      return <ChangeDiff name={name} args={args} previous={previous} />;
    case "shell": {
      const output = result && !result.isError ? previewText(shellOutput(result.text).output) : undefined;
      // Windows programs end lines with CRLF.
      const lines = output?.split(/\r?\n/) ?? [];
      if (lines.at(-1) === "") lines.pop();
      return (
        <>
          <pre class="command">{str(args.command) ?? ""}</pre>
          {output !== undefined && (
            <pre class="output" tabIndex={0}>
              {lines.slice(0, OUTPUT_LINES).join("\n")}
              {lines.length > OUTPUT_LINES && `\n… ${plural(lines.length - OUTPUT_LINES, "more line")} in the full output`}
            </pre>
          )}
        </>
      );
    }
    case "read":
    case "grep":
    case "find":
    case "ls":
    case "web_search":
      // The heading says what was looked at; what was found is the full output.
      return null;
    case "tasks": {
      // The task list (ticket 07): the list as the call set it.
      const tasks = tasksOf(args);
      if (tasks) return <TaskItems tasks={tasks} />;
      return <pre class="arguments" tabIndex={0}>{JSON.stringify(args, null, 2)}</pre>;
    }
    default:
      return <pre class="arguments" tabIndex={0}>{JSON.stringify(args, null, 2)}</pre>;
  }
}

/** What the heading says of the outcome: the exit code, the lines changed, an error, or without a result, that it is running, waits for the developer's answer, or was cut off (it may have started). */
function status(name: string, args: Args, previous: PreviousContent | undefined, result: ToolResult | undefined, running: boolean, asking: boolean): string | undefined {
  if (!result) return running ? "running" : asking ? "waiting for your answer" : "did not finish";
  if (result.isError) return "error";
  const job = result.backgroundJob;
  if (job && name === "shell") return showMarks.value ? "background" : `background job #${job.id}`;
  if (job && name === "job") {
    if (job.exitCode !== undefined) return `exit ${job.exitCode}`;
    if (job.stopRequested) return "stop unconfirmed";
    if (job.exitUnknown) return "exit unknown";
    if (job.stopped) return job.running ? "stopping" : "stopped";
    return job.running ? job.quietPoll ? "no new output" : "still running" : "ended";
  }
  if (foundNothing(name, args, result)) return "no matches";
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
      <summary>{`${result.name} result${result.isError ? " (error)" : ""}: ${approxTokens(result.text.length)}`}</summary>
      <pre>{result.text}</pre>
    </details>
  );
}

/** A running command's latest lines, in a box that does not grow; or why there are none yet. */
function LiveTail({ command, live }: { command: string; live?: string }) {
  const output = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const text = !live ? undefined : previewText(live).replace(/\r?\n$/, "");
  useLayoutEffect(() => {
    const box = output.current;
    if (box && follow.current) box.scrollTop = box.scrollHeight;
  }, [text]);
  useLayoutEffect(() => {
    const box = output.current;
    if (!box) return;
    const resize = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight;
    });
    resize.observe(box);
    return () => resize.disconnect();
  }, [Boolean(text)]);
  if (text) return (
    <pre class="output live" ref={output} tabIndex={0} role="region" aria-label="Recent command output"
      onScroll={({ currentTarget: box }) => {
        follow.current = box.scrollHeight - box.clientHeight - box.scrollTop <= 2;
      }}>{text}</pre>
  );
  return <p class="live-note">{redirectsOutput(command) ? "Its output goes to a file, so nothing shows until it ends." : "Nothing printed yet."}</p>;
}

/**
 * `running`: the call was let through and has no result yet (a live session's running turn). `asking`: its permission
 * prompt waits for an answer. `live`: what it has printed lately.
 * `callId`: the call's id, by which a `delegate` card finds its workers (milestone ten, ticket 07).
 */
export function ToolCard({
  skillName,
  name,
  args,
  previous,
  result,
  running = false,
  asking = false,
  live,
  callId,
  jobSubject,
}: {
  name: string;
  args: unknown;
  previous?: PreviousContent;
  result?: ToolResult;
  running?: boolean;
  asking?: boolean;
  live?: string;
  callId?: string;
  jobSubject?: string;
  skillName?: string;
}) {
  const a = argsOf(args);
  const id = name === "job" ? result?.backgroundJob?.id ?? jobId(a) : undefined;
  // With task marks on, the mark names the job, so the subject need not say its number again.
  const [open, onToggle] = useOpen();
  const list = name === "tasks" ? tasksOf(a) : undefined;
  // Open, the plan's items say what is being worked on; its heading need not as well.
  const about = list && open ? progress(list) : id === undefined ? subject(name, a) : showMarks.value ? jobSubject || "background job" : `#${id}${jobSubject ? ` · ${jobSubject}` : ""}`;
  // The task mark the user chose in Appearance (#121): a background command keeps its job number wherever it shows.
  const mark = name === "shell" && result?.backgroundJob && !result.isError ? result.backgroundJob.id : id;
  const command = name === "shell" ? str(a.command) : undefined;
  // In words, the model's when it gave them; the command itself is on hover and inside.
  const does = shellWords(name, a);
  const more = command !== undefined && !does ? describeCommand(command).more : 0;
  const state = status(name, a, previous, result, running, asking);
  const stage: Stage = result ? "done" : running ? "running" : "asked";
  const failed = callFailed(name, a, result);
  const skillVerb = failed ? "Failed to read skill" : stage === "running" ? "Reading skill"
    : a.offset !== undefined || a.limit !== undefined ? "Read skill range" : "Read skill";
  const dim = foundNothing(name, a, result);
  // Keep only previews the user actually saw. Reopening history should not
  // mount a scrolling box for every command in a long session.
  const streamed = useRef(false);
  if (name === "shell" && live) streamed.current = true;
  const retained = result && streamed.current && !autoCollapseOutput.value && !open
    ? shellOutput(result.text).output : undefined;
  // Collapsed, a command's output shows only in an open card.
  const tail = name === "shell" && (!autoCollapseOutput.value || open) && (result ? !!retained?.trim() : running || live !== undefined);
  const chief = name === "delegate" && currentSessionId.value;
  const workers = chief && callId ? delegateRows(chief, callId) : [];
  const exceptions = workers.filter(row => ["failed", "stopped", "cancelled"].includes(row.state));
  const heading = <>
    {mark !== undefined && <TaskMark n={mark} />}
    {does ? <span class="does" title={command}>{does}</span> : <span class="tool-name">{skillName ? skillVerb : name === "job" && a.stop === true ? stage === "running" ? "Stopping job" : "Stop job" : verb(name, previous, stage)}</span>}
    {!does && (skillName || about !== undefined) && (
      // A job and a plan are told in words; anything else by its path, pattern or command.
      name === "job" || name === "tasks" ? <span class="does">{about}</span> : <code class="subject" title={command ?? about}>
        {skillName ?? about}
      </code>
    )}
    {exceptions.length > 0 && <span class="status">{exceptions.length === 1
      ? `Job ${exceptions[0]!.job} ${exceptions[0]!.words}` : `${exceptions.length} incomplete`}</span>}
    {more > 0 && <span class="more">{`+${more} more`}</span>}
    {/* A command that went well needs no word for it; one that did not says how it ended. */}
    {state && <span class={`status${state === "exit 0" ? " went-well" : ""}`}>{state}</span>}
  </>;
  return (
    <div class={`item tool card${failed ? " failed" : ""}${dim ? " dim" : ""}`} data-tool={name} data-skill={skillName ? "true" : undefined} data-running={running && !result ? "true" : undefined}>
      {/* Closed: one line, until a click (or Ctrl+O) opens it; what is inside is rendered only while open. */}
      {name === "job" && !result ? <div class="job-pending">{heading}</div> : <details open={open} onToggle={onToggle}>
        <summary>{heading}</summary>
        {chief && callId && <DelegateWorkers chief={chief} callId={callId} rows={workers} />}
        {open && name !== "job" && <Body name={name} args={a} previous={previous} result={result} />}
        {/* The plan is all there is to a task list's result. */}
        {open && result && (name !== "tasks" || result.isError) && <FullOutput result={result} />}
      </details>}
      {tail && <LiveTail command={str(a.command) ?? ""} live={retained ?? live} />}
    </div>
  );
}


/** A background command's mark, styled by the Appearance choice; hidden unless the user chose marks. */
export function TaskMark({ n }: { n: number }) {
  return <span class="task-mark" style={{ "--mark": `var(--cat-${((n - 1) % 5 + 5) % 5 + 1})` }}><span class="tm-num">{`#${n}`}</span><span class="tm-cue">{`CUE ${n}`}</span></span>;
}
