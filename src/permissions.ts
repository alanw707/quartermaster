/**
 * Permission levels. A level is chosen when the session starts and holds for
 * the whole session. "ask" asks before every write, edit and command;
 * "allow-edits" lets writes and edits through and still asks for commands.
 */
export const PERMISSION_LEVELS = ["ask", "allow-edits"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = "ask";

export function isPermissionLevel(name: string): name is PermissionLevel {
  return (PERMISSION_LEVELS as readonly string[]).includes(name);
}

/** How a call was decided, as written to the session record's `permission` event. */
export type PermissionDecision = {
  decision: "allowed" | "denied";
  /** "user": the developer answered. "level": the session's level allowed it. "end_of_input": there was no one to ask. "interrupt": Ctrl+C while the prompt waited. */
  by: "user" | "level" | "end_of_input" | "interrupt";
};

/** Tools that change nothing and so never go through the permission check. */
const NO_PERMISSION_NEEDED = new Set(["read"]);
/** Tools the "allow-edits" level lets through. */
const EDITS = new Set(["write", "edit"]);

export type PermissionCheck = {
  level: PermissionLevel;
  /** Shows text to the developer. */
  write: (text: string) => void;
  /** Reads the developer's answer; undefined when input has ended or `signal` aborted. Without it every asked call is denied. */
  readAnswer?: (signal?: AbortSignal) => Promise<string | undefined>;
  /** The turn's abort signal. An interrupt while the prompt waits denies the call. */
  signal?: AbortSignal;
};

/**
 * Decide one tool call. Returns undefined for a tool that needs no permission.
 * A tool this module does not know is asked about, so a new tool is never
 * allowed by oversight.
 */
export async function decide(check: PermissionCheck, toolName: string, args: unknown): Promise<PermissionDecision | undefined> {
  if (NO_PERMISSION_NEEDED.has(toolName)) return undefined;
  if (check.level === "allow-edits" && EDITS.has(toolName)) return { decision: "allowed", by: "level" };

  check.write(`${describeCall(toolName, args)}\nAllow? [y/n] `);
  const answer = await check.readAnswer?.(check.signal);
  if (check.signal?.aborted) {
    check.write("\n(interrupted: denied)\n");
    return { decision: "denied", by: "interrupt" };
  }
  if (answer === undefined) {
    check.write("\n(no answer: denied)\n");
    return { decision: "denied", by: "end_of_input" };
  }
  const yes = /^(y|yes)$/i.test(answer.trim());
  return { decision: yes ? "allowed" : "denied", by: "user" };
}

/** The result text the model gets for a denied call. */
export function deniedReason(toolName: string): string {
  return `The ${toolName} call was denied by user. It did not run and nothing was changed. Do not repeat it unchanged; try another way or ask the user what they want.`;
}

const indent = (text: string) => text.split("\n").map((line) => `  | ${line}`).join("\n");

/** What the developer is shown before answering: the whole of what will be written or run. */
export function describeCall(toolName: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (toolName === "write") {
    return `Permission needed to write ${a.path} (${String(a.content).length} characters):\n${indent(String(a.content))}`;
  }
  if (toolName === "edit") {
    return `Permission needed to edit ${a.path}, replacing:\n${indent(String(a.oldText))}\nwith:\n${indent(String(a.newText))}`;
  }
  if (toolName === "shell") {
    return `Permission needed to run a command:\n${indent(String(a.command))}`;
  }
  return `Permission needed to call ${toolName}:\n${indent(JSON.stringify(args, null, 2))}`;
}
