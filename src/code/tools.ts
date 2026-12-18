import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { existsSync, readFileSync } from "node:fs";
import { changeFile, type FileChange as CheckpointChange, type SessionFiles } from "../checkpoints/change.ts";
import { textSha256 } from "../checkpoints/seen.ts";
import { sha256 } from "../checkpoints/store.ts";
import { unifiedDiff } from "../checkpoints/restore.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../tools/cap.ts";
import { resolveInFolder, shownPath, type ToolContext, type UndescribedTool } from "../tools/context.ts";
import { applyEdits, CodeIntelligenceError, type CodeDiagnostic, type CodeLocation, type FileChange, type LanguageAdapter } from "./adapter.ts";

/**
 * The code tools (milestone eleven, tickets 02–04; ADR-0025): `definition`, `references`,
 * `diagnostics` and `rename`, answered by the folder's language adapter. Resident, sent right
 * before `delegate`, in a session whose folder held TypeScript when it started; a continued
 * session has them only when it recorded them (ADR-0006). A failure of the language server is
 * a tool error saying so and naming `grep` and `read` instead: nothing answers by text search
 * in its place. `rename` is a write: its edits are worked out first (`planRename`, called by the
 * runner's permission check so the prompt shows a diff per file), then applied through
 * milestone eight's checkpointed writes, each file recorded as `file_changed` `by: "rename"`.
 */

export const DEFINITION = "definition";
export const REFERENCES = "references";
export const DIAGNOSTICS = "diagnostics";
export const RENAME = "rename";

/** The four tools' names, in the order they are sent. */
export const CODE_TOOL_NAMES = [DEFINITION, REFERENCES, DIAGNOSTICS, RENAME] as const;

export function isCodeTool(name: string): boolean {
  return (CODE_TOOL_NAMES as readonly string[]).includes(name);
}

// Parameter descriptions stay in code (ADR-0012); each tool's own description is `prompts/tools/<name>.md`.
const path = Type.String({ description: "File, relative to the session's folder." });
const line = Type.Optional(Type.Number({ description: "1-based." }));
const column = Type.Optional(Type.Number({ description: "1-based, in characters." }));
const symbol = Type.Optional(Type.String({ description: "Name, in place of column (and line)." }));

export const POSITION_PARAMETERS = Type.Object({ path, line, column, symbol });
export const DIAGNOSTICS_PARAMETERS = Type.Object({ path: Type.Optional(Type.String({ description: "File; default the whole project." })) });
export const RENAME_PARAMETERS = Type.Object({ path, line, column, symbol, newName: Type.String() });

/** Each tool's parameters, by name, for the prompt preview. */
export const CODE_TOOL_PARAMETERS = {
  [DEFINITION]: POSITION_PARAMETERS,
  [REFERENCES]: POSITION_PARAMETERS,
  [DIAGNOSTICS]: DIAGNOSTICS_PARAMETERS,
  [RENAME]: RENAME_PARAMETERS,
} as const;

type PositionArgs = Static<typeof POSITION_PARAMETERS>;
type RenameArgs = Static<typeof RENAME_PARAMETERS>;

/** The words every failure of the language server ends with: the model searches by text itself. */
export const FALLBACK = "Use grep and read instead.";

/** A session whose record has the code tools, in a folder that holds no TypeScript any more. */
export const NO_LANGUAGE = "The session's folder holds no TypeScript project any more, so the code tools have no language server.";

/** One file of a rename, as worked out before anything is written. */
export type RenameFile = { full: string; shown: string; before: Buffer; after: string; edits: number };

/** A rename worked out: its files and what the permission prompt shows, or why there is nothing to apply. */
export type RenamePlan = { files: RenameFile[]; sourceVersion?: number; from: string; to: string; description: string } | { error: Error };

export type CodeToolsOptions = {
  cwd: string;
  /** The folder's adapter; null for a continued session whose folder holds no TypeScript any more. */
  adapter: LanguageAdapter | null;
  outputCap?: number;
  checkpoints?: SessionFiles;
};

const MAX_LINE_SHOWN = 200;

/** The tool error for a failure: the server's own refusal as it is, anything else with the fallback. */
function failure(error: unknown): Error {
  if (error instanceof CodeIntelligenceError && error.kind === "refused") return new Error(error.message);
  if (error instanceof CodeIntelligenceError) return new Error(`${error.message} ${FALLBACK}`);
  return error instanceof Error ? error : new Error(String(error));
}

/** `head` and `lines` joined, at most about `cap` characters, with a last line saying how many were left out. */
function capped(head: string, lines: string[], cap: number): string {
  let out = head;
  for (let i = 0; i < lines.length; i++) {
    const next = `${out}\n${lines[i]}`;
    if (next.length > cap - 80) return `${out}\n… ${lines.length - i} more not shown.`;
    out = next;
  }
  return out;
}

const text = (body: string, details?: unknown): AgentToolResult<unknown> => ({ content: [{ type: "text", text: body }], details });

/** Escaped for a regular expression. */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The word (identifier) at a model position in `text`, or "" when there is none. */
function wordAt(text: string, line: number, column: number): string {
  const content = [...(text.split(/\r\n|\r|\n/)[line - 1] ?? "")];
  const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_$]/u.test(c);
  let from = column - 1;
  let to = column - 1;
  while (isWord(content[from - 1])) from--;
  while (isWord(content[to])) to++;
  return content.slice(from, to).join("");
}

export class CodeTools {
  private readonly context: ToolContext;
  /** Renames worked out by the permission check, by tool call id: the edits shown are the edits applied. */
  private readonly plans = new Map<string, RenamePlan>();

  constructor(private readonly options: CodeToolsOptions) {
    this.context = { cwd: options.cwd, ...(options.checkpoints ? { checkpoints: options.checkpoints } : {}) };
  }

  private get cap(): number {
    return this.options.outputCap ?? DEFAULT_TOOL_OUTPUT_CAP;
  }

  private adapter(): LanguageAdapter {
    if (!this.options.adapter) throw new Error(`${NO_LANGUAGE} ${FALLBACK}`);
    return this.options.adapter;
  }

  /** The file a call names, inside the session's folder, and its text; an error when it is not there. */
  private file(given: string): { full: string; text: string } {
    const full = resolveInFolder(this.context, given);
    if (!existsSync(full)) throw new Error(`Not found: ${given}`);
    return { full, text: readFileSync(full, "utf8") };
  }

  /** The position a call names: its line and column, or where its `symbol` first occurs (on its `line`, if given). */
  private position(args: PositionArgs): { full: string; text: string; line: number; column: number } {
    const { full, text } = this.file(args.path);
    if (args.line !== undefined && args.column !== undefined) return { full, text, line: args.line, column: args.column };
    if (!args.symbol) throw new Error("Give line and column, or symbol.");
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_$])${escape(args.symbol)}(?![\\p{L}\\p{N}_$])`, "u");
    const lines = text.split(/\r\n|\r|\n/);
    for (let at = 0; at < lines.length; at++) {
      if (args.line !== undefined && at !== args.line - 1) continue;
      const match = pattern.exec(lines[at]!);
      if (match) return { full, text, line: at + 1, column: [...lines[at]!.slice(0, match.index)].length + 1 };
    }
    throw new Error(`${args.symbol} does not occur in ${args.path}${args.line !== undefined ? ` on line ${args.line}` : ""}.`);
  }

  /** Locations as `path:line:column: text of the line`, each file read once. */
  private locationLines(locations: CodeLocation[]): string[] {
    const texts = new Map<string, string[]>();
    return locations.map((location) => {
      let lines = texts.get(location.file);
      if (!lines && location.lineText === undefined) {
        lines = existsSync(location.file) ? readFileSync(location.file, "utf8").split(/\r\n|\r|\n/) : [];
        texts.set(location.file, lines);
      }
      const content = (location.lineText ?? lines?.[location.start.line - 1] ?? "").trim();
      const shown = content.length > MAX_LINE_SHOWN ? `${content.slice(0, MAX_LINE_SHOWN)}…` : content;
      return `${shownPath(this.context, location.file)}:${location.start.line}:${location.start.column}: ${shown}`;
    });
  }

  private definitionTool(): UndescribedTool<typeof POSITION_PARAMETERS> {
    return {
      name: DEFINITION,
      readOnly: true,
      label: "Definition",
      parameters: POSITION_PARAMETERS,
      execute: async (_id, args) => {
        const at = this.position(args);
        let found: CodeLocation[];
        try {
          found = await this.adapter().definition(at.full, at.line, at.column);
        } catch (error) {
          throw failure(error);
        }
        if (found.length === 0) return text(`No definition found at ${args.path}:${at.line}:${at.column}.`);
        return text(capped(`${found.length === 1 ? "Defined at" : `${found.length} definitions`}:`, this.locationLines(found), this.cap));
      },
    };
  }

  private referencesTool(): UndescribedTool<typeof POSITION_PARAMETERS> {
    return {
      name: REFERENCES,
      readOnly: true,
      label: "References",
      parameters: POSITION_PARAMETERS,
      execute: async (_id, args) => {
        const at = this.position(args);
        let found: CodeLocation[];
        try {
          found = await this.adapter().references(at.full, at.line, at.column);
        } catch (error) {
          throw failure(error);
        }
        if (found.length === 0) return text(`No references found at ${args.path}:${at.line}:${at.column}.`);
        const files = new Set(found.map((location) => location.file)).size;
        const head = `${found.length} reference${found.length === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}, the declaration included:`;
        return text(capped(head, this.locationLines(found), this.cap));
      },
    };
  }

  private diagnosticsTool(): UndescribedTool<typeof DIAGNOSTICS_PARAMETERS> {
    return {
      name: DIAGNOSTICS,
      readOnly: true,
      label: "Diagnostics",
      parameters: DIAGNOSTICS_PARAMETERS,
      execute: async (_id, args) => {
        const given = args.path?.trim() ? args.path : undefined;
        const full = given === undefined ? undefined : this.file(given).full;
        let found: CodeDiagnostic[];
        try {
          found = await this.adapter().diagnostics(full);
        } catch (error) {
          throw failure(error);
        }
        return text(diagnosticsText(found, given ?? "the project", (file) => shownPath(this.context, file), this.cap));
      },
    };
  }

  /**
   * Work out a rename: the language server's edits, each file's new text, and the permission
   * prompt's text with a diff per file. Kept for the call's `execute`, so what is shown is what
   * is applied. Never throws: a rename that cannot be worked out is a plan with its error.
   */
  async planRename(toolCallId: string, args: unknown): Promise<RenamePlan> {
    const plan = await this.plan(args as RenameArgs).catch((error: unknown) => ({ error: failure(error) }));
    this.plans.set(toolCallId, plan);
    return plan;
  }

  private async plan(args: RenameArgs): Promise<RenamePlan> {
    if (typeof args?.newName !== "string" || args.newName.trim() === "") throw new Error("Give newName.");
    const at = this.position(args);
    const from = wordAt(at.text, at.line, at.column);
    const edits = await this.adapter().rename(at.full, at.line, at.column, args.newName);
    if (readFileSync(at.full, "utf8") !== at.text) throw new Error("The selected file changed. Nothing was changed. Read the file and call rename again.");
    const files: RenameFile[] = [];
    for (const file of edits) {
      if (file.edits.length === 0) continue;
      let full: string;
      try {
        full = resolveInFolder(this.context, file.file);
      } catch {
        throw new Error(`The rename would change ${file.file}, outside the session's folder. Nothing was changed.`);
      }
      const before = readFileSync(full);
      const original = before.toString("utf8");
      if (file.sourceText !== undefined && file.sourceText !== original) throw new Error("A rename target changed. Nothing was changed. Read the file and call rename again.");
      const after = applyEdits(original, file.edits);
      if (after !== original) files.push({ full, shown: shownPath(this.context, full), before, after, edits: file.edits.length });
    }
    files.sort((a, b) => a.shown.localeCompare(b.shown));
    if (files.length === 0) throw new Error(`Nothing to rename at ${args.path}:${at.line}:${at.column}.`);
    const count = files.reduce((sum, file) => sum + file.edits, 0);
    const indent = (diff: string) => diff.split("\n").map((l) => `  | ${l}`).join("\n");
    const description = [
      `Permission needed to rename ${from || "the symbol"} to ${args.newName}: ${count} change${count === 1 ? "" : "s"} in ${files.length} file${files.length === 1 ? "" : "s"}:`,
      ...files.map((file) => indent(unifiedDiff(file.shown, file.before.toString("utf8"), file.after))),
    ].join("\n");
    return { files, from, to: args.newName, description, sourceVersion: edits[0]?.sourceVersion };
  }

  private renameTool(): UndescribedTool<typeof RENAME_PARAMETERS> {
    return {
      name: RENAME,
      label: "Rename",
      parameters: RENAME_PARAMETERS,
      execute: async (id, args) => {
        const plan = this.plans.get(id) ?? (await this.planRename(id, args));
        this.plans.delete(id);
        if ("error" in plan) throw plan.error;
        const version = await this.adapter().sourceVersion?.();
        // Every file must still be as it was when the edits were worked out (and shown); else nothing is written.
        const changed = plan.files.filter((file) => {
          try {
            return sha256(readFileSync(file.full)) !== sha256(file.before);
          } catch {
            return true;
          }
        });
        if (changed.length > 0) {
          throw new Error(`${changed.map((file) => file.shown).join(", ")} changed since the rename was worked out. Nothing was changed; call rename again.`);
        }
        if (plan.sourceVersion !== undefined && plan.sourceVersion !== version) {
          throw new Error("Project sources changed since the preview. Nothing was changed. Review the new callers and call rename again.");
        }
        const seen = this.options.checkpoints?.seen;
        const changes: CheckpointChange[] = [];
        const seenFiles: { path: string; fileSha256: string }[] = [];
        for (const file of plan.files) {
          // A file the session had seen as it was is seen as renamed; one it never read stays unread for the stale-file guard.
          const wasSeen = seen !== undefined && seen.get(file.full) === textSha256(file.before);
          const files = this.options.checkpoints ? { store: this.options.checkpoints.store, ...(wasSeen ? { seen } : {}) } : undefined;
          let change: CheckpointChange;
          try {
            change = changeFile(files, file.full, file.shown, file.before, file.after, "rename");
          } catch (error) {
            const done = changes.length > 0 ? ` ${changes.map((c) => c.path).join(", ")} had been changed already.` : "";
            throw new Error(`Could not write ${file.shown}: ${error instanceof Error ? error.message : String(error)}.${done}`);
          }
          changes.push(change);
          if (wasSeen) seenFiles.push({ path: file.shown, fileSha256: change.after! });
        }
        const count = plan.files.reduce((sum, file) => sum + file.edits, 0);
        const list = plan.files.map((file) => `${file.shown} (${file.edits})`).join(", ");
        // `changes`: recorded as `file_changed`, one per file; `seenFiles`: what the stale-file guard remembers.
        return text(`Renamed ${plan.from || "the symbol"} to ${plan.to}: ${count} change${count === 1 ? "" : "s"} in ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}: ${list}.`, {
          changes,
          seenFiles,
        });
      },
    };
  }

  /** The four tools, in order, before their descriptions. */
  tools(): UndescribedTool<any>[] {
    return [this.definitionTool(), this.referencesTool(), this.diagnosticsTool(), this.renameTool()];
  }

  /** Tells the language server of files the session changed (`file_changed`), so its next answer reads them. */
  filesChanged(changes: readonly CheckpointChange[]): void {
    if (!this.options.adapter || changes.length === 0) return;
    const told: FileChange[] = changes.map((change) => ({
      file: change.path,
      change: change.before === null ? "created" : change.after === null ? "deleted" : "changed",
    }));
    this.options.adapter.filesChanged(told);
  }

  async stop(): Promise<void> {
    await this.options.adapter?.stop();
  }
}

/**
 * Diagnostics as the model reads them: errors and warnings one a line, `path:line:column: severity
 * code: message`, errors first, and the hints and suggestions (mostly unused names) as a count.
 */
export function diagnosticsText(found: CodeDiagnostic[], where: string, shown: (file: string) => string, cap: number): string {
  const rank = (d: CodeDiagnostic) => (d.severity === "error" ? 0 : 1);
  const listed = found
    .filter((d) => d.severity === "error" || d.severity === "warning")
    .sort((a, b) => rank(a) - rank(b) || shown(a.file).localeCompare(shown(b.file)) || a.start.line - b.start.line || a.start.column - b.start.column);
  const hints = found.length - listed.length;
  const errors = listed.filter((d) => d.severity === "error").length;
  const warnings = listed.length - errors;
  const files = new Set(listed.map((d) => d.file)).size;
  const hintText = hints > 0 ? ` ${hints} hint${hints === 1 ? "" : "s"} (unused names and suggestions) not shown.` : "";
  if (listed.length === 0) return `No errors or warnings in ${where}.${hintText}`;
  const head = `${errors} error${errors === 1 ? "" : "s"} and ${warnings} warning${warnings === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}.${hintText}`;
  const lines = listed.map((d) => {
    const code = d.code === undefined ? "" : d.source === undefined || d.source === "ts" ? ` TS${d.code}` : ` ${d.source} ${d.code}`;
    return `${shown(d.file)}:${d.start.line}:${d.start.column}: ${d.severity}${code}: ${d.message.replace(/\r?\n\s*/g, " ")}`;
  });
  return capped(head, lines, cap);
}
