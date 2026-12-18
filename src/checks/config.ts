import { visualProblem, type Visual } from "../browser/visual-config.ts";
/**
 * Checks in the config (milestone nine, ticket 01; ADR-0022): what a project
 * names as its checks, and how a config file's entries are told right or wrong.
 * Pure: settings.ts reads the files and layers them (ADR-0012).
 *
 * In a config file, `checks` is either the list of checks itself or a section:
 *
 *   "checks": [{ "name": "typecheck", "command": "bun run typecheck" }]
 *   "checks": { "list": [...], "baseline": true, "tellModel": true, "knownFailures": ["e2e"] }
 *
 * The list is merged by name across the layers: a user's check runs in every
 * project, and a project's check of the same name replaces it.
 */

/** The parsers a check may name for its output (ticket 04); `none` reads the exit code only. */
export const CHECK_FORMATS = ["none", "bun", "tap", "junit"] as const;
export type CheckFormat = (typeof CHECK_FORMATS)[number];

/** One check, as the settings hold it: every field filled in. */
export type CheckConfig = {
  /** Paths known not to affect this check. Only used for automatic verification. */
  autoIgnore?: string[];
  visual?: Visual;
  /** How the check is named in the record, the verdict and the app: unique in the list. */
  name: string;
  /** The command line, run in the session's shell in the session's folder. */
  command: string;
  /** Whether "verified" waits on it. Default true. */
  required: boolean;
  /** How long it may run before it and everything it started are stopped. Default 600. */
  timeoutSeconds: number;
  /** How its output names failing tests. Default `none`. */
  format: CheckFormat;
};

/** The `checks` section of the settings. */
export type CheckSettings = {
  /** The checks, in the order they run. */
  list: CheckConfig[];
  /** Run the required checks on the starting state, before the session's first turn (ticket 02). Default on. */
  baseline: boolean;
  /** Send the results to the model as a recorded notice (ticket 03). Default on. */
  tellModel: boolean;
  /** Checks the developer knows fail (ticket 02), or tests as `check:test` (ticket 04): a failure of one does not stop "verified". */
  knownFailures: string[];
};

export const DEFAULT_CHECK_TIMEOUT_SECONDS = 600;
/** The longest a check may be given, as for a shell call. */
export const MAX_CHECK_TIMEOUT_SECONDS = 3600;

export const DEFAULT_CHECK_SETTINGS: CheckSettings = { list: [], baseline: true, tellModel: true, knownFailures: [] };

const FIELDS = ["name", "command", "required", "timeoutSeconds", "format", "autoIgnore"];

/** Which entry is wrong: by its name when it has one, else by its place. */
const entryName = (entry: unknown, index: number) => {
  const name = (entry as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.trim() ? `"${name}"` : `number ${index + 1}`;
};

/**
 * What is wrong with a list of checks, as the end of `has a "checks" that ...`
 * (the loader's words), or undefined when it is right.
 */
export function checkListProblem(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'is not a list of checks, such as [{ "name": "typecheck", "command": "bun run typecheck" }]';
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const which = `has a check ${entryName(entry, index)}`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return `${which} that is not an object with a "name" and a "command"`;
    const e = entry as Record<string, unknown>;
    const visual = e.kind === "visual";
    const allowed = visual ? ["name", "kind", "url", "steps", "expectText", "baseline", "threshold", "viewport", "required", "timeoutSeconds"] : FIELDS;
    const stranger = Object.keys(e).find((key) => !allowed.includes(key));
    if (stranger !== undefined) return `${which} with "${stranger}", which a check does not have (it has ${allowed.map((f) => `"${f}"`).join(", ")})`;
    if (typeof e.name !== "string" || !e.name.trim()) return `${which} with no "name"`;
    if (seen.has(e.name)) return `has two checks named "${e.name}"`;
    seen.add(e.name);
    if (visual) {
      const issue = visualProblem(e);
      if (issue) return which + " that " + issue;
    } else if (typeof e.command !== "string" || !e.command.trim()) return `${which} whose "command" is not a command line`;
    if (e.autoIgnore !== undefined && (!Array.isArray(e.autoIgnore) || !e.autoIgnore.every(path =>
      typeof path === "string" && /^(?:[\w.-]+\/)*(?:[\w.-]+|\*\*\/\*\.\w+)$/.test(path) && !path.split("/").some(part => part === "." || part === "..")))) {
      return `${which} whose "autoIgnore" must list relative file names or patterns like ui/**/*.css`;
    }
    if (e.required !== undefined && typeof e.required !== "boolean") return `${which} whose "required" is not true or false`;
    if (
      e.timeoutSeconds !== undefined &&
      !(typeof e.timeoutSeconds === "number" && e.timeoutSeconds > 0 && e.timeoutSeconds <= MAX_CHECK_TIMEOUT_SECONDS)
    ) {
      return `${which} whose "timeoutSeconds" is not a number of seconds above 0 and at most ${MAX_CHECK_TIMEOUT_SECONDS}`;
    }
    if (e.format !== undefined && !(CHECK_FORMATS as readonly unknown[]).includes(e.format)) {
      return `${which} whose "format" is not one of ${CHECK_FORMATS.map((f) => `"${f}"`).join(", ")}`;
    }
  }
  return undefined;
}

/** A right entry with its defaults filled in. */
export function filledCheck(entry: Record<string, unknown>): CheckConfig {
  return {
    name: String(entry.name),
    ...(Array.isArray(entry.autoIgnore) && entry.autoIgnore.length ? { autoIgnore: entry.autoIgnore as string[] } : {}),
    ...(entry.kind === "visual" ? {visual: entry as Visual} : {}),
    command: entry.kind === "visual" ? "Visual check " + entry.url : String(entry.command),
    required: entry.required === undefined ? true : Boolean(entry.required),
    timeoutSeconds: typeof entry.timeoutSeconds === "number" ? entry.timeoutSeconds : DEFAULT_CHECK_TIMEOUT_SECONDS,
    format: (entry.format as CheckFormat | undefined) ?? "none",
  };
}

/** A later layer's checks over an earlier one's: one of the same name replaces it in its place; a new one is added at the end. */
export function mergeChecks(before: readonly CheckConfig[], later: readonly CheckConfig[]): CheckConfig[] {
  const merged = [...before];
  for (const check of later) {
    const at = merged.findIndex((c) => c.name === check.name);
    if (at >= 0) merged[at] = check;
    else merged.push(check);
  }
  return merged;
}
