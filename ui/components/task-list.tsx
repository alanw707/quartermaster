import { useLayoutEffect, useRef } from "preact/hooks";
import type { LiveEntry, LiveSession } from "../state/sessions.ts";

function latestPlan(entries: readonly LiveEntry[]): Task[] | undefined {
  let id: string | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    const item = entry.kind === "exchange" ? entry.item : entry;
    if (item.name !== "tasks") continue;
    if (item.kind === "tool_result" && !item.isError) id = item.toolCallId;
    if (id !== undefined && item.toolCallId === id && (item.kind === "tool_call" || item.kind === "tool")) return tasksOf(item.arguments);
  }
}

export function PinnedPlan({ session }: { session: LiveSession }) {
  const tasks = latestPlan(session.entries.value);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = list.current;
    const current = box?.querySelector<HTMLElement>(".in_progress");
    if (box && current) box.scrollTop = current.offsetTop - (box.clientHeight - current.offsetHeight) / 2;
  }, [tasks]);
  if (!tasks?.length) return null;
  return <section class="pinned-plan" aria-label="Plan" style={{ flex: "0 1 auto", minHeight: "3.5rem", maxHeight: "24vh", display: "flex", flexDirection: "column", background: "var(--surface)", borderRadius: "12px", padding: "var(--s-2) var(--s-3)", fontSize: "var(--text-sm)" }}>
    <strong aria-live="polite">Plan · {progress(tasks)}</strong>
    <div ref={list} style={{ overflowY: "auto", position: "relative", overflowWrap: "anywhere" }}><TaskItems tasks={tasks} /></div>
  </section>;
}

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

/** "1 of 3 done". */
export const progress = (tasks: readonly Task[]) => `${tasks.filter((task) => task.status === "done").length} of ${tasks.length} done`;

/** The tasks, one per line, each with its status. */
export function TaskItems({ tasks }: { tasks: readonly Task[] }) {
  if (tasks.length === 0) return <p class="muted">The task list is empty.</p>;
  return (
    <ol class="tasks">
      {tasks.map((task, n) => (
        <li key={n} class={`task ${task.status}`}>
          <span class="task-status"><span class="spoken">{WORDS[task.status]}</span></span> <span class="task-content">{task.content}</span>
        </li>
      ))}
    </ol>
  );
}
