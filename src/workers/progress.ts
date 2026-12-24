import type { RunnerEvent } from "../events.ts";
import { asOp } from "../tools/file-op.ts";

/** Report observed results, never raw command output or the worker's private reasoning. */
export class WorkerProgress {
  private calls = new Map<string, { name: string; path?: string }>();
  private reads = new Set<string>();
  private last = "No tool completed";

  observe(event: RunnerEvent) {
    if (event.type === "tool_call") {
      const args = event.inner ? (event.arguments as { arguments?: unknown })?.arguments : event.arguments;
      const op = asOp(event.inner ?? event.name, args);
      const path = (op.args as { path?: unknown })?.path;
      this.calls.set(event.toolCallId, { name: op.name, path: typeof path === "string" ? path : undefined });
    } else if (event.type === "tool_result") {
      const call = this.calls.get(event.toolCallId);
      this.calls.delete(event.toolCallId);
      const name = call?.name ?? event.name;
      const outcome = event.isError ? "failed" : event.backgroundJob?.running ? "running in background"
        : name === "shell" || name === "job" ? "returned" : "succeeded";
      this.last = `${name} ${outcome}`;
      if (!event.isError && call?.name === "read" && call.path) this.reads.add(call.path);
    }
  }

  summary() {
    const files = [...this.reads].slice(-12).map(p => p.replace(/[\r\n]/g, " ").slice(0, 180));
    const omitted = this.reads.size - files.length;
    return `Partial progress — Last step: ${this.last}.\nFiles read: ${files.join(", ") || "none recorded"}${omitted ? ` (+${omitted} earlier)` : ""}`;
  }
}
