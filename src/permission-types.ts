/**
 * The "always allow" rules' types, shared by the permission checks (permissions.ts) and the rule files
 * (permission-rules.ts), apart from both, so neither imports the other's types (scripts/check-imports.ts
 * fails on any import cycle, type-only ones included). Each is re-exported where it used to live.
 */

/** An "always allow" rule: a tool, and for a shell rule the command prefix it lets through. */
export type PermissionRule = { tool: string; prefix?: string };
export type RuleSource = "user" | "project";
/** A rule with the file it came from. */
export type SourcedRule = { rule: PermissionRule; source: RuleSource; file: string };

/**
 * The "always allow" rules a check consults and adds to (`ruleBook` in
 * permission-rules.ts makes the session's).
 */
export type RuleBook = {
  /** The rules that let this call through, or undefined when it must be asked about. */
  match(toolName: string, args: unknown): SourcedRule[] | undefined;
  /** Save a rule made by an "always" answer. Throws when it cannot be saved. */
  save(rule: PermissionRule): SourcedRule;
  /** The prefix "always" proposes for a command. */
  propose(command: string): string;
  /** What is wrong with a prefix typed for a shell rule, or undefined. */
  prefixProblem(prefix: string): string | undefined;
};
