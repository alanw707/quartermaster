import { Type } from "@mariozechner/pi-ai";
import type { UndescribedTool } from "./context.ts";
import { FILE, FILE_OPS, isFileOp, OP_ARGUMENTS, type FileOp } from "./file-op.ts";

/**
 * The `file` tool (milestone 7B, ticket 05): `read`, `write` and `edit` as one tool, `op` choosing the
 * handler. It runs the three tools' own handlers, so every behaviour is theirs: the folder's bounds, the
 * stale-file guard, checkpoints and `file_changed`, the results and their `details`. Its definition takes the
 * place of the three, where `read` was (`undescribedTools`). Only the ops whose tools are on are offered.
 */
export function fileTool(handlers: Partial<Record<FileOp, UndescribedTool<any>>>): UndescribedTool<any> {
  const ops = FILE_OPS.filter((op) => handlers[op] !== undefined);
  const parameters = Type.Object({
    op: Type.Union(
      ops.map((op) => Type.Literal(op)),
      { description: "read, write or edit." },
    ),
    path: Type.String({ description: "Path of the file, relative to the session's folder." }),
    ...(handlers.read
      ? {
          offset: Type.Optional(Type.Integer({ minimum: 1, description: "read: first line to return, from 1." })),
          limit: Type.Optional(Type.Integer({ minimum: 1, description: "read: number of lines to return." })),
        }
      : {}),
    ...(handlers.write ? { content: Type.Optional(Type.String({ description: "write: the full content of the file." })) } : {}),
    ...(handlers.edit
      ? {
          oldText: Type.Optional(Type.String({ description: "edit: the exact text to replace. It must occur once in the file." })),
          newText: Type.Optional(Type.String({ description: "edit: the text to put in its place." })),
        }
      : {}),
  });
  return {
    name: FILE,
    readOnly: (args) => (args as { op?: unknown } | undefined)?.op === "read",
    label: "File",
    parameters,
    async execute(id, args, signal, onUpdate) {
      const { op, path, ...rest } = args as Record<string, unknown>;
      const handler = isFileOp(op) ? handlers[op] : undefined;
      if (!isFileOp(op) || !handler) throw new Error(`op "${String(op)}" is not one of ${ops.join(", ")}.`);
      const takes = OP_ARGUMENTS[op];
      const stranger = Object.keys(rest).find((key) => rest[key] !== undefined && !takes.includes(key));
      if (stranger !== undefined) throw new Error(`op ${op} does not take ${stranger}; it takes path${takes.length > 0 ? `, ${takes.join(", ")}` : ""}.`);
      const missing = op === "write" ? ["content"] : op === "edit" ? ["oldText", "newText"] : [];
      const absent = missing.filter((key) => typeof rest[key] !== "string");
      if (absent.length > 0) throw new Error(`op ${op} needs ${absent.join(" and ")}.`);
      return handler.execute(id, { path, ...rest }, signal, onUpdate);
    },
  };
}
