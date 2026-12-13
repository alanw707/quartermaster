/**
 * The task list (milestone five, ticket 07), a built-in extension written
 * against the public extension API only, as a developer's own would be.
 *
 * - **The tool.** `tasks { items: { content, status }[] }` replaces the whole
 *   list each time. It is read-only, so it is never asked about, and asks to
 *   be sent in full (`core`); the built-in config's `tools.core` agrees.
 * - **The reminder.** At `turn_end`, when tasks are still open and the turn
 *   made no tool calls, or worked on after its last `tasks` call (the model
 *   did things and never marked them), it sends `TASKS-REMINDER.md` as a follow-up. The
 *   turn is over by then, so the message waits for the next turn and is sent
 *   before the developer's message (ticket 03's rule). Once per turn, and never
 *   twice in a row: the next reminder waits for a turn that called `tasks`.
 * - **Across a Handoff.** At `session_start` of a session started from a
 *   Handoff, it reads the earlier session's record for its last `tasks` call
 *   and, when tasks were open, sends them (`TASKS-HANDOFF.md`) for the first turn.
 *   A workflow the Handoff carries (milestone thirteen) leads the list, one task per stage.
 *
 * Every text the model reads is a prompt file, read through `qm.prompt` while
 * the factory runs, so the session records where each came from.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionApi } from "../../src/extensions.ts";
import { workflowTasks, type CarriedWorkflow } from "../../src/workflows/state.ts";

/** The tool's name; also what the app looks for to pin the list. */
export const TASKS_TOOL = "tasks";

export type TaskStatus = "pending" | "in_progress" | "done";
export type Task = { content: string; status: TaskStatus };

/** How a status reads in the tool's result and in the carried message. */
const LABELS: Record<TaskStatus, string> = { pending: "pending", in_progress: "in progress", done: "done" };

/** One line per task, `[status] content`. */
export const taskLines = (items: readonly Task[]) => items.map((item) => `[${LABELS[item.status]}] ${item.content}`).join("\n");
const isOpen = (item: Task) => item.status !== "done";

type Event = { type: string; [field: string]: unknown };

/**
 * The tool's schema, built with the TypeBox `Type` given (the API's `qm.Type`). Exported for Settings'
 * prompt preview, which shows the definition a new session would send without loading the extension.
 */
export function tasksParameters(Type: ExtensionApi["Type"]) {
  return Type.Object({
    items: Type.Array(
      Type.Object({
        content: Type.String({ description: "A few words." }),
        // A plain string enum, which every provider's schema dialect takes (a union of literals is not).
        status: Type.String({ enum: ["pending", "in_progress", "done"] }),
      }),
      { description: "The whole list, in order." },
    ),
  });
}

/**
 * The list as a record's last successful `tasks` call left it, whether called
 * directly or through `use_tool`; undefined when there was none.
 */
export function lastList(events: readonly Event[]): Task[] | undefined {
  const failed = new Set(
    events
      .filter((e) => e.type === "tool_result" && (e.message as { isError?: boolean } | undefined)?.isError)
      .map((e) => (e.message as { toolCallId?: string }).toolCallId),
  );
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type !== "tool_call" || failed.has(event.toolCallId as string)) continue;
    const args = event.name === TASKS_TOOL ? event.arguments : event.inner === TASKS_TOOL ? (event.arguments as { arguments?: unknown })?.arguments : undefined;
    const items = (args as { items?: unknown } | undefined)?.items;
    if (Array.isArray(items)) return items as Task[];
  }
  return undefined;
}

/** A record read line by line; a line that is not JSON is skipped. */
function readRecord(path: string): Event[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line.trim() ? [JSON.parse(line) as Event] : [];
      } catch {
        return [];
      }
    });
}

export default function tasks(qm: ExtensionApi): void {
  const description = qm.prompt(`tools/${TASKS_TOOL}.md`);
  const reminder = qm.prompt("TASKS-REMINDER.md");
  const carried = qm.prompt("TASKS-HANDOFF.md");
  const { Type } = qm;

  /** The list as the model last set it. */
  let list: Task[] = [];
  /** Tool calls the running turn has made, and the name of its last. */
  let calls = 0;
  let lastCall: string | undefined;
  /** The last turn without tool calls got a reminder: the next one waits for a turn that made some. */
  let reminded = false;

  qm.registerTool(
    {
      name: TASKS_TOOL,
      label: "Tasks",
      description,
      readOnly: true,
      parameters: tasksParameters(Type),
      async execute(_toolCallId: string, params: { items: { content: string; status: string }[] }) {
        // The schema's enum has already held `status` to the three.
        list = params.items.map(({ content, status }) => ({ content, status: status as TaskStatus }));
        const text = list.length === 0 ? "The task list is empty." : taskLines(list);
        return { content: [{ type: "text" as const, text }], details: { items: list } };
      },
    },
    { core: true },
  );

  qm.on("session_start", ({ continued }) => {
    const events = qm.record.events() as readonly Event[];
    // A continued session picks up the list its record left.
    if (continued) {
      list = lastList(events) ?? [];
      return;
    }
    const startedFrom = events.find((e) => e.type === "started_from");
    if (typeof startedFrom?.sessionId !== "string") return;
    const earlier = lastList(readRecord(join(qm.paths.home, "sessions", `${startedFrom.sessionId}.jsonl`))) ?? [];
    // A workflow the Handoff carries (milestone thirteen, ticket 05) leads the list: its stages, the gate pending said.
    const workflow = startedFrom.workflow as CarriedWorkflow | undefined;
    const stages = workflow?.definition?.stages ? workflowTasks(workflow) : [];
    const open = [...stages, ...earlier.filter(isOpen).filter((item) => !stages.some((stage) => stage.content === item.content))];
    if (open.length === 0) return;
    // The new session starts from them: the reminder works for them until the model sets its own list.
    list = open;
    qm.sendMessage(carried.replace("{{tasks}}", taskLines(open)), { deliverAs: "nextTurn" });
  });

  qm.on("turn_start", () => {
    calls = 0;
    lastCall = undefined;
  });
  qm.on("tool_call", ({ name }) => {
    calls++;
    lastCall = name;
    if (name === TASKS_TOOL) reminded = false;
  });
  qm.on("turn_end", ({ ok, interrupted }) => {
    // The list was the last thing the model touched: it is up to date.
    if (lastCall === TASKS_TOOL) return;
    // A turn that failed or was stopped is the developer's to pick up, not the model's.
    if (!ok || interrupted || reminded || !list.some(isOpen)) return;
    reminded = true;
    qm.sendMessage(reminder, { deliverAs: "followUp" });
  });
}
