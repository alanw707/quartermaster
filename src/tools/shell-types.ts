import type { ShellName } from "../settings.ts";

/**
 * The shell the shell tool runs commands in, chosen once when the session
 * starts from the `shell` setting.
 */
export type ShellChoice = {
  /** The setting's value. */
  name: ShellName;
  /** What is started: `pwsh`, `powershell`, or the full path of Git Bash's `bash.exe`. */
  program: string;
  /** What the session record's `session_start.shell` says: `pwsh`, `powershell` or `bash`. */
  recorded: string;
  /** The shell's name for people and the model: "PowerShell" or "Git Bash" (for the system prompt's `{{shell}}`). */
  label: string;
  /** Commands run in the sandbox (ADR-0035). */
  sandbox?: true;
};
