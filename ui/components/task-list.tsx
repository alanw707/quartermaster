/**
 * The task list (milestone five, ticket 07) as it shows in a `tasks` tool card:
 * the list as the call set it. It is not pinned above the composer: the Exchange
 * holds each list where the model wrote it (milestone six).
 */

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
