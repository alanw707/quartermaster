import { chatImageSrc } from "../../src/chat-image.ts";
import { endStatus } from "../state/session-words.ts";
import { BrowserEvidence } from "./evidence.tsx";
/** One item of a session's exchange, as the record holds it. */
import { count, describeCommand, shellWords, shownCall } from "../format.ts";
import { chatLink } from "../state/preview.ts";
import { Markdown } from "./markdown.tsx";
import { ReplyText } from "./reply-text.tsx";
import { DialogLine } from "./dialog.tsx";
import { callFailed, callSubject, FullOutput, jobId, ToolCard, type ToolResult } from "./tool-card.tsx";
import { Thinking, Turns, type Role, type Row, type TurnMark } from "./turns.tsx";
import { usageCost, usageWords } from "../state/working-line.ts";

/**
 * The results to show inside their call's card, by tool call id: every
 * `tool_result` among `items` whose `tool_call` is there too. A result
 * without its call (none in a well-formed record) still shows on its own.
 * Shell results that started a job also supply the subject of later checks.
 */
export function indexChatCalls(items: readonly any[]): ChatCallIndex {
  const index = new ChatCallIndex();
  for (const item of items) index.add(item);
  return index;
}

/**
 * `indexChatCalls`, kept up to date an item at a time: a live session adds its
 * items as they arrive, so the whole record is not read again for each one.
 */
export class ChatCallIndex {
  private readonly calls = new Map<string, { name: string; args: unknown }>();
  private readonly origins = new Map<number, { callId: string; subject: string }>();
  readonly results = new Map<string, ToolResult>();
  readonly jobOrigins = new Map<string, { callId: string; subject: string; id: number }>();
  readonly approvals = new Set<string>();
  readonly failures = new Set<string>();

  add(item: any): void {
    if (item?.kind === "session_end" || item?.kind === "continued") this.origins.clear();
    if (item?.kind === "permission" && !quietDecision(item.how)) this.approvals.add(item.toolCallId);
    if (item?.kind === "tool_call") {
      const call = shownCall(item);
      this.calls.set(item.toolCallId, call);
      if (call.name === "job") {
        const id = jobId(call.args);
        const origin = id === undefined ? undefined : this.origins.get(id);
        if (id !== undefined && origin) this.jobOrigins.set(item.toolCallId, { ...origin, id });
      }
    }
    if (item?.kind === "tool_result") {
      const call = this.calls.get(item.toolCallId);
      if (!call) return;
      const result: ToolResult = item.inner ? { ...item, name: item.inner } : item;
      this.results.set(item.toolCallId, result);
      if (callFailed(call.name, call.args, result)) this.failures.add(item.toolCallId);
      const command = (call.args as { command?: unknown } | undefined)?.command;
      if (!result.isError && call.name === "shell" && result.name === "shell" && result.backgroundJob && typeof command === "string") {
        this.origins.set(result.backgroundJob.id, { callId: item.toolCallId, subject: shellWords(call.name, call.args) ?? describeCommand(command).main });
      }
    }
  }
}

type ChatCalls = Pick<ChatCallIndex, "results" | "jobOrigins" | "approvals" | "failures">;

/** A call's row with what its result says: whether it failed, and the background job it started or checked. */
export function resultRow(row: Row, { results, jobOrigins, approvals, failures }: ChatCalls): Row {
  const { callId } = row;
  if (!callId) return row;
  if (row.tool && failures.has(callId)) row = { ...row, failed: true };
  const result = results.get(callId);
  const job = result?.backgroundJob;
  if (!job || result.isError) return row;
  if (row.toolName === "shell" && result.name === "shell") return { ...row, jobActivity: true };
  const origin = jobOrigins.get(callId);
  if (row.toolName === "job" && result.name === "job" && job.quietPoll && origin?.id === job.id && !approvals.has(callId)) {
    return { ...row, quietPollFor: origin.callId };
  }
  return row;
}

/** A warning without the command line's `notice:` label: its colour already says what it is. */
export const noticeWords = (text: unknown): string => String(text).replace(/^notice: (.)/, (_, first: string) => first.toUpperCase());

/** A recorded exchange: each item in order, a tool call's result inside its card, a turn at a time (turns.tsx). */
export function ExchangeList({ items, mark }: { items: readonly any[]; mark?: TurnMark }) {
  const calls = indexChatCalls(items);
  return <Turns running={false} mark={mark} rows={items.flatMap((item, n) => endedThenContinued(item, items[n + 1]) ? [] : [resultRow(itemRow(item, n,
    <ExchangeItem key={n} item={item} after={items[n - 1]} results={calls.results} jobSubject={calls.jobOrigins.get(item.toolCallId)?.subject} />), calls)])} />;
}

/** A session's end with the break right after it: the break's line tells both. */
export const endedThenContinued = (item: any, next: any): boolean => item?.kind === "session_end" && next?.kind === "continued";

/** What a recorded item is to its turn (turns.tsx). */
export function itemRole(item: any): Role {
  switch (item?.kind) {
    case "user":
      // An extension's message or a recall note (`by`) is a note to the model, not the developer's turn.
      return item.by ? "work" : "developer";
    case "reply":
      return item.stopReason === "error" || item.stopReason === "aborted" ? "keep" : "reply";
    case "team_update":
    case "warning":
    case "dialog":
    case "interrupt":
      return "keep";
    // A model switch (ADR-0018) is made between turns, and shows there; a fallback (ADR-0026) within one, and stays in sight.
    case "model_changed":
      return item.reason?.kind === "fallback" ? "keep" : "apart";
    case "head_moved":
    // Milestone nine: checks run between turns, and show there; so does telling the model their results.
    case "check_run":
    case "checks_reported":
    // Milestone thirteen: a workflow's stages and gates move between turns.
    case "workflow":
    case "session_end":
    case "continued":
      return "apart";
    default:
      return "work";
  }
}

/** A recorded item as a row of its turn: timed by the record. */
export function itemRow(item: any, key: string | number, node: preact.ComponentChildren): Row {
  const time = typeof item?.time === "string" ? Date.parse(item.time) : undefined;
  return {
    key,
    role: itemRole(item),
    node,
    ...(item?.kind === "turn_usage" ? { ends: true } : {}),
    ...(item?.kind === "user" && item.by ? { note: true } : {}),
    ...(item?.kind === "user" && !item.by && item.delivery === "steer" ? { steer: true } : {}),
    ...(item?.kind === "tool_call" ? { ...callRow(item), callId: String(item.toolCallId) } : {}),
    ...(item?.kind === "thinking" ? { thought: () => item } : {}),
    // Shown in its card, or saying nothing its card does not: it renders nothing (milestone six's Explored runs pass over it).
    ...(item?.kind === "tool_result" && !item.changedBy ? { silent: true } : {}),
    ...(item?.kind === "permission" && quietDecision(item.how) ? { silent: true } : {}),
    ...(time !== undefined && !Number.isNaN(time) ? { time } : {}),
  };
}

/**
 * A permission decision that says nothing worth a row: a read-only tool's (ticket 04), and yolo's,
 * which the session's head says once, loudly, for every call (critique live#10).
 */
export const quietDecision = (how: string | undefined) => how === "read_only" || how === "yolo";

/** A tool call's row facts: the tool it shows and what it worked on. */
export function callRow(call: { name: string; skillName?: string; inner?: string; arguments?: unknown }): Pick<Row, "tool" | "toolName" | "subject"> {
  const { name, args } = shownCall(call);
  if (call.skillName) return { tool: true, toolName: "skill", subject: call.skillName };
  return { tool: true, toolName: name, subject: callSubject(name, args) };
}

/** How a queued message the loop took is named (milestone five, ticket 05). */
export const DELIVERY = { steer: "steer", followUp: "queued", nextTurn: "next turn" } as const;

/** One item. `results` (or the item's own `result`) are those shown in their call's card (`indexChatCalls`); such a result renders nothing of its own. */
/** The pictures sent with a message, if any. */
function Screenshots({ item }: { item: any }) {
  const images = item.images ?? (item.image ? [item.image] : []);
  return images.length === 0 ? null : (
    <div class={`chat-screenshots${images.length > 1 ? " multi" : ""}`}>
      {images.map((image: any, i: number) => (
        <img key={i} class="chat-screenshot" src={chatImageSrc(image)} alt={`Attached screenshot ${i + 1}`} loading="lazy" />
      ))}
    </div>
  );
}

export function ExchangeItem({ item, after, results, result = results?.get(item.toolCallId), live, running, asking, jobSubject }: { item: any; /** The item before it. */ after?: any; results?: ReadonlyMap<string, ToolResult>; result?: ToolResult; live?: string; running?: boolean; asking?: boolean; jobSubject?: string }) {
  switch (item.kind) {
    case "user":
      // An extension's or memory's note to the model is no part of the talk: a quiet line, its words a click away.
      // A workflow step's instructions are Quartermaster's own, and stay in sight below.
      if (item.source !== "quartermaster" && item.by !== "quartermaster" && (item.by || item.source === "extension" || item.source === "memory")) {
        const label = item.label ?? item.by ?? "";
        return (
          <details class="item meta model-note" data-source={item.source ?? "extension"}>
            <summary>{`Note to the model from ${label.replace(/ \(.*\)$/, "")}`}</summary>
            <Who text={label} />
            <pre>{String(item.text ?? "")}</pre>
            <Screenshots item={item} />
          </details>
        );
      }
      // A message Quartermaster wrote (the Handoff drafting instruction) carries its own label.
      return (
        // `source` (ticket 11): whose words these are; live items the record has not given one are the developer's.
        <div class={`item user${item.requestedBy || item.source === "quartermaster" ? " quartermaster" : ""}`} data-source={item.source ?? (item.by ? "extension" : "developer")}>
          <Who text={item.source === "handoff" ? "Handoff" : item.label ?? (item.delivery ? `you (${DELIVERY[item.delivery as "steer" | "followUp"]})` : "you")} />
          {/* Typed versus sent (ticket 03): what the developer typed, when an extension changed it. */}
          {item.changedBy && item.typed !== undefined && <div class="typed meta">{`typed: ${item.typed}`}</div>}
          {item.text && <pre onClick={chatLink}>{String(item.text).split(/(https?:\/\/[^\s<>"`]+[^\s<>"`.,;:!?)\]])/gi).map((part,i)=>i%2===0 ? part :
            <><a href={part} target="_blank" rel="noopener noreferrer" title={"Open in Browser panel · "+part}>{part}</a><button type="button" class="open-external" title={"Open in external browser · "+part} aria-label={"Open in external browser · "+part}>↗</button></>)}</pre>}
          <Screenshots item={item} />
        </div>
      );
    case "thinking":
      return <Thinking text={item.text} ms={item.ms} />;
    case "team_update":
      return <section class="team-update">
        <strong>{item.blocked ? "Some work needs attention" : "Team results"}</strong>
        {item.reports.map((report: { brief: string; text: string }, index: number) =>
          <div key={index}><h4>{report.brief}</h4><Markdown text={report.text} /></div>)}
      </section>;
    case "reply":
      return (
        <div class="item reply">
          <Who text={`model${item.stopReason === "error" || item.stopReason === "aborted" ? ` (${item.stopReason})` : ""}`} />
          <ReplyText text={item.text} />
          {item.errorMessage && <p class="error">{item.errorMessage}</p>}
        </div>
      );
    case "tool_call":
      return <ToolCard {...shownCall(item)} skillName={item.skillName} previous={item.previous} result={result} live={live} running={running} asking={asking} callId={item.toolCallId} jobSubject={jobSubject} />;
    case "permission":
      if (quietDecision(item.how)) return null;
      return (
        <div class={`item meta${item.how === "extension" ? " blocked" : ""}`}>
          {/* Blocked by an extension's `tool_call` handler (ticket 03), with the reason the model was given. */}
          {item.how === "extension"
            ? `${item.inner ?? item.name}: blocked by the extension ${item.by}: ${item.reason ?? "no reason given"}`
            : `${item.inner ?? item.name}: ${item.decision} (by ${item.by === "user" ? "you" : item.by})`}
          {/* An "always" answer's rule, in the command line's words (cli-output.ts describeRule). */}
          {item.saved &&
            `; always allowed from now on: ${item.saved.prefix !== undefined ? `${item.saved.tool} commands starting with "${item.saved.prefix}"` : `every ${item.saved.tool} call`}, saved in ${item.saved.file}`}
        </div>
      );
    case "tool_result":
      // A result an extension changed (ticket 03) says so beside its card, which shows what was sent.
      if (result) return item.changedBy ? <div class="item meta changed">{`${item.inner ?? item.name} result changed by ${item.changedBy.join(", ")}`}</div> : null;
      return (
        <div class="item">
          <FullOutput result={item} />
        </div>
      );
    case "interrupt":
      return <div class="item meta">{`turn ${item.turn} interrupted during ${item.during ?? "?"}`}</div>;
    case "warning":
      return <div class="item warning">{noticeWords(item.text)}</div>;
    case "turn_usage": {
      const t = item.tokens;
      return (
        <UsageRow
          words={usageWords(t, usageCost(item.costText))}
          full={`turn ${item.turn}: ${count(t.input)} input, ${count(t.output)} output, ${count(t.cacheRead)} cached-read, ${count(t.cacheWrite)} cache-write; ${item.costText}`}
        />
      );
    }
    case "dialog":
      // An extension's dialog or notification (milestone five, ticket 04).
      return <DialogLine item={item} />;
    case "session_end":
      return <div class="item meta">{`Session ${endStatus(item.reason)}`}</div>;
    case "continued": {
      // Ticket 06: the session was continued after its end, which this line tells too when it came right before.
      const label = endedThenContinued(after, item) ? `Session ${endStatus(after.reason)} · ${item.label}` : item.label;
      return (
        <div class="item continued" role="separator" aria-label={label}>
          <span>{label}</span>
        </div>
      );
    }
    case "lookup_added":
      // Ticket 08's record event, labelled (ticket 11): a source's tools joined the lookup when a search listed them.
      return <div class="item meta lookup-added">{`${item.source}'s tools joined the lookup: ${item.tools.join(", ")}`}</div>;
    case "head_moved":
      // Milestone eight, ticket 04: a quiet line, the notice the model was sent before the developer's message.
      return <div class="item meta head-moved">{item.text}</div>;
    case "checks_reported":
      // Milestone nine, ticket 03: a quiet line, the notice the model was sent folded under it.
      return (
        <details class="item meta checks-reported">
          <summary>{item.text}</summary>
          <pre>{item.notice}</pre>
        </details>
      );
    case "model_changed":
      // ADR-0018: the model, thinking level or context window changed from the next request on.
      // Milestone twelve: a fallback after a rate limit or overload is marked, still a quiet line.
      return <div class={`item meta model-changed${item.reason?.kind === "fallback" ? " fallback" : ""}`}>{item.text}</div>;
    case "browser_action":
      return <BrowserEvidence id={item.sessionId} action={item} />;
    case "check_run":
      // Milestone nine: a check's result, its output's end folded under it.
      return (
        <details class={`item meta check-run${item.passed ? " passed" : " failed"}`} data-check={item.name}>
          <summary>{item.text}</summary>
          <pre>{`> ${item.command}${item.tail ? `\n${item.tail}` : ""}`}</pre>
        </details>
      );
    case "workflow":
      // Milestone thirteen: a stage moved, or the developer answered a gate; a quiet line.
      return (
        <div class={`item meta workflow${item.gate === "pending" ? " gate-pending" : ""}${item.decision ? ` gate-${item.decision}` : ""}`} data-workflow={item.name} data-stage={item.stage}>
          {item.text}
        </div>
      );
    default:
      return <div class="item meta">{JSON.stringify(item)}</div>;
  }
}

/**
 * A turn's usage among its work (critique live#10): one quiet line, "18.4k tokens · $0.062",
 * that opens to the full account the record or the core gave.
 */
export function UsageRow({ words, full }: { words: string; full: string }) {
  return (
    <details class="item meta usage">
      <summary>{words}</summary>
      <pre>{full}</pre>
    </details>
  );
}

/**
 * Who an item is from. A plain "you" or "model" is said to a screen reader only: the
 * message's shape says it on screen. A label that says more (a steer, an extension,
 * a Handoff, an error) stays shown.
 */
export function Who({ text }: { text: string }) {
  return <div class={text === "you" || text === "model" ? "who plain" : "who"}>{text}</div>;
}
