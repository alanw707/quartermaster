/**
 * The task list (milestone five, ticket 07): the model's plan, as its latest
 * `tasks` call set it, pinned above the docked composer and collapsible; and
 * the list as it shows in a `tasks` tool card.
 *
 * The list is read from the session's entries, not kept apart: a call that
 * streams in, and the calls a reopened session's record holds, both arrive
 * there, so the pinned list is the record's last list either way.
 */
import { useState } from "preact/hooks";
import { shownCall } from "../format.ts";
import type { LiveEntry } from "../state/sessions.ts";

export type TaskStatus = "pending" | "in_progress" | "done";
export type Task = { content: string; status: TaskStatus };

const STATUSES: readonly string[] = ["pending", "in_progress", "done"];
/** How each status reads beside its task. */
const WORDS: Record<TaskStatus, string> = { pending: "pending", in_progress: "in progress", done: "done" };

/** A `tasks` call's list, or undefined when its arguments are not one (a call the tool refused). */
export function tasksOf(args: unknown): Task[] | undefined {
  const items = (args as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return undefined;
  const valid = items.every((item) => typeof item?.content === "string" && STATUSES.includes(item?.status));
  return valid ? (items as Task[]) : undefined;
}

/** The latest list among a session's entries, whether recorded before the page opened or called since. */
export function latestTasks(entries: readonly LiveEntry[]): Task[] | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    const call =
      entry.kind === "tool" ? { name: entry.name, args: entry.arguments } : entry.kind === "exchange" && entry.item.kind === "tool_call" ? shownCall(entry.item) : undefined;
    if (call?.name !== "tasks") continue;
    const tasks = tasksOf(call.args);
    if (tasks) return tasks;
  }
  return undefined;
}

/** "1 of 3 done". */
export const progress = (tasks: readonly Task[]) => `${tasks.filter((task) => task.status === "done").length} of ${tasks.length} done`;

/** The tasks, one per line, each with its status. */
export function TaskItems({ tasks }: { tasks: readonly Task[] }) {
  if (tasks.length === 0) return <p class="muted">The task list is empty.</p>;
  return (
    <ol class="tasks">
      {tasks.map((task, n) => (
        <li key={n} class={`task ${task.status}`}>
          <span class="task-status">{WORDS[task.status]}</span> <span class="task-content">{task.content}</span>
        </li>
      ))}
    </ol>
  );
}

/** The latest list, pinned above the composer: its heading says how far along it is, and hides or shows the list. */
export function PinnedTasks({ entries }: { entries: readonly LiveEntry[] }) {
  const [open, setOpen] = useState(true);
  const tasks = latestTasks(entries);
  if (!tasks) return null;
  const current = tasks.find((task) => task.status === "in_progress");
  return (
    <section id="tasks" aria-label="Task list">
      <button type="button" class="tasks-toggle" aria-expanded={open} aria-controls="tasks-items" onClick={() => setOpen(!open)}>
        <span class="tasks-title">Tasks</span> <span class="tasks-progress">{progress(tasks)}</span>
        {/* Collapsed, the heading still says what is being worked on. */}
        {!open && current && <span class="tasks-current">{` · ${current.content}`}</span>}
      </button>
      {open && (
        <div id="tasks-items">
          <TaskItems tasks={tasks} />
        </div>
      )}
    </section>
  );
}
