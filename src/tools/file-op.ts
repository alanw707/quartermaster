/**
 * The `file` tool (milestone 7B, ticket 05; `tools.interface: "file"`): one tool in place of `read`, `write`
 * and `edit`, its `op` choosing which of the three handlers runs. Everything that decides by a tool's name
 * (permissions, the stale-file guard, the preview rules, the checkpoints' recovery, a Handoff's files) sees a
 * `file` call as the tool its op names, with that tool's own arguments, through `asOp`. Pure, and free of
 * imports, so any module may use it.
 */

export const FILE = "file";
export const FILE_OPS = ["read", "write", "edit"] as const;
export type FileOp = (typeof FILE_OPS)[number];

/** The arguments each op takes besides `path`; any other is refused. */
export const OP_ARGUMENTS: Record<FileOp, readonly string[]> = {
  read: ["offset", "limit"],
  write: ["content"],
  edit: ["oldText", "newText"],
};

export const isFileOp = (op: unknown): op is FileOp => typeof op === "string" && (FILE_OPS as readonly string[]).includes(op);

/**
 * A call as the tool that acts: a `file` call with a known op as that op's tool (`read`, `write` or `edit`)
 * and its arguments without `op`; any other call as it is.
 */
export function asOp(name: string, args: unknown): { name: string; args: unknown } {
  if (name !== FILE || typeof args !== "object" || args === null) return { name, args };
  const { op, ...rest } = args as Record<string, unknown>;
  return isFileOp(op) ? { name: op, args: rest } : { name, args };
}

/** A `file` call's op, or undefined for any other call. */
export function opOf(name: string, args: unknown): FileOp | undefined {
  if (name !== FILE) return undefined;
  const op = (args as { op?: unknown } | null | undefined)?.op;
  return isFileOp(op) ? op : undefined;
}
