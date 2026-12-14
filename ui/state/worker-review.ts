/** Each changed path counts once, even when three workers conflict in pairs. */
type Review = {
  workers: readonly {
    state: string;
    files: readonly { path: string; conflict: boolean }[];
    worktree?: { exists: boolean };
    discarded?: boolean;
    note?: string;
  }[];
  unstarted?: readonly unknown[];
};

export function reviewSummary({ workers, unstarted = [] }: Review): string {
  const jobs = workers.length + unstarted.length;
  const reported = workers.filter((worker) => worker.state === "reported").length;
  const unavailable = workers.some((worker) => worker.worktree && !worker.discarded && (!worker.worktree.exists || worker.note));
  const paths = new Set<string>();
  const conflicts = new Set<string>();
  for (const worker of workers) {
    for (const file of worker.files) {
      const key = file.path.toLowerCase(); // Git emits slash-separated paths on Windows.
      paths.add(key);
      if (file.conflict) conflicts.add(key);
    }
  }
  const parts = [`${reported} of ${jobs} workers reported`, `${paths.size} ${unavailable ? "visible " : ""}file${paths.size === 1 ? "" : "s"}`];
  if (conflicts.size) parts.push(`${conflicts.size} in conflict`);
  if (unavailable) parts.push("Some changes unavailable");
  return parts.join(" · ");
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What an accept did, in a line: "Accepted: 2 files applied, 1 left in conflict". */
export function acceptedWords(counts: { applied: number; conflict: number; skipped: number; changed: number }): string {
  const parts = [`${plural(counts.applied, "file")} applied`];
  if (counts.conflict > 0) parts.push(`${counts.conflict} left in conflict`);
  if (counts.skipped > 0) parts.push(`${counts.skipped} skipped`);
  if (counts.changed > 0) parts.push(`${counts.changed} changed meanwhile and left as ${counts.changed === 1 ? "it is" : "they are"}`);
  if (counts.applied) return `Accepted: ${parts.join(", ")}`;
  return parts.length === 1 ? "Nothing to apply" : `Nothing applied. ${parts.slice(1).join(", ")}`;
}

/** Use the assignment's own words, without asking another model to invent a title. */
export function assignmentLabel(brief: string | undefined, number: number): string {
  const first = brief?.trim().split(/\r?\n/, 1)[0]?.replace(/^#{1,6}\s+/, "").replace(/\s+/g, " ");
  if (!first) return "Worker " + number;
  if (first.length <= 100) return first;
  const prefix = first.slice(0, 99);
  const space = prefix.lastIndexOf(" ");
  return (space >= 70 ? prefix.slice(0, space) : prefix) + "…";
}
