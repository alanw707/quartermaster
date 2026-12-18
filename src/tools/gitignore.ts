import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `.gitignore` matching, written here so the search tools need no `git` and
 * no external binary. The `grep`, `find` and `ls` tools use it through
 * `walkFolder` (walk.ts); the composer's `@file` completion can use it the
 * same way, or ask `Gitignore.ignores` about one path.
 *
 * Follows gitignore(5): blank lines and `#` comments are skipped, `!` re-includes,
 * a trailing `/` matches folders only, a pattern with a `/` before its end is
 * anchored to the folder of its `.gitignore`, one without matches a name at
 * any depth below it, and `**` matches across folders. Rules in a deeper
 * `.gitignore` come after those above it, and the last rule that matches
 * wins. A file in an ignored folder stays ignored, as in git, because the
 * folder is never entered. `.git/` itself is always ignored.
 *
 * Not read: `.git/info/exclude` and the global excludes file
 * (`core.excludesFile`): the rules are the project's, in its files.
 */

/** One rule of a `.gitignore`. */
export type GitignoreRule = {
  /** The folder of the `.gitignore` the rule is in, relative to the root, with `/`; "" for the root. */
  base: string;
  /** The line as written, for messages. */
  pattern: string;
  /** `!pattern`: a match re-includes the path. */
  negate: boolean;
  /** `pattern/`: matches folders only. */
  dirOnly: boolean;
  /** Matched against the path below `base` (anchored) or against the name alone. */
  anchored: boolean;
  regex: RegExp;
};

/** Git for Windows ignores case by default (`core.ignorecase`), so matching does too there. */
const IGNORE_CASE = process.platform === "win32" || process.platform === "darwin";

/** Turn one glob of a `.gitignore` (without its `!` and trailing `/`) into a regular expression source. */
function globToRegex(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "\\" && i + 1 < glob.length) {
      out += escapeRegex(glob[++i]!);
    } else if (c === "*") {
      if (glob[i + 1] === "*") {
        const atStart = i === 0 || glob[i - 1] === "/";
        const atEnd = i + 2 === glob.length || glob[i + 2] === "/";
        if (atStart && atEnd) {
          i++;
          if (i + 1 === glob.length) {
            // `x/**`: everything inside (the `/` before it is already in `out`).
            out += ".*";
          } else {
            // `**/` at the start or `/**/` in the middle: zero or more folders.
            i++;
            out += "(?:.*/)?";
          }
          continue;
        }
        // Any other `**` is two ordinary asterisks.
        i++;
        out += "[^/]*";
        continue;
      }
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (c === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close < 0) {
        out += "\\[";
        continue;
      }
      let body = glob.slice(i + 1, close);
      if (body.startsWith("!") || body.startsWith("^")) body = "^" + body.slice(1);
      out += "[" + body + "]";
      i = close;
    } else {
      out += escapeRegex(c);
    }
  }
  return out;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * Parse the text of one `.gitignore` in the folder `base` (relative to the
 * root, with `/`; "" for the root) into its rules, in order.
 */
export function parseGitignore(text: string, base = ""): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    // Trailing spaces go unless escaped with a backslash.
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith("\\!") || line.startsWith("\\#")) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.replace(/\/+$/, "");
    }
    if (line === "") continue;
    // A slash at the start or in the middle anchors the pattern to its folder.
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    rules.push({ base, pattern: raw.trim(), negate, dirOnly, anchored, regex: new RegExp(`^${globToRegex(line)}$`, IGNORE_CASE ? "i" : "") });
  }
  return rules;
}

/**
 * Whether these rules, in order, ignore one path (relative to the root, with
 * `/`). Undefined when no rule matches, so a caller can fall back to what a
 * shallower file said; the last rule that matches decides.
 */
export function matchRules(rules: readonly GitignoreRule[], path: string, isDir: boolean): boolean | undefined {
  let result: boolean | undefined;
  let name: string | undefined;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let below: string;
    const at = rule.base.length;
    if (at === 0) below = path;
    else if (path.length > at && path.charCodeAt(at) === 47 /* "/" */ && path.startsWith(rule.base)) below = path.slice(at + 1);
    else continue;
    // A rule without a slash matches the name alone, which is the same for every rule based above it.
    const subject = rule.anchored ? below : (name ??= path.slice(path.lastIndexOf("/") + 1));
    if (rule.regex.test(subject)) result = !rule.negate;
  }
  return result;
}

/**
 * The `.gitignore` rules of one folder tree. Each folder's `.gitignore` is
 * read the first time a path in it is asked about, and kept, as are the rules
 * in force in each folder (its own after those of every folder above it).
 */
export class Gitignore {
  private readonly cache = new Map<string, GitignoreRule[]>();
  private readonly chains = new Map<string, readonly GitignoreRule[]>();

  /** `root`: the folder the paths are relative to, usually the session's folder. */
  constructor(readonly root: string) {}

  /** The rules of the `.gitignore` in one folder (relative, with `/`; "" for the root), or none. */
  rulesOf(folder: string): GitignoreRule[] {
    let rules = this.cache.get(folder);
    if (!rules) {
      try {
        rules = parseGitignore(readFileSync(join(this.root, folder, ".gitignore"), "utf8"), folder);
      } catch {
        rules = [];
      }
      this.cache.set(folder, rules);
    }
    return rules;
  }

  /**
   * Every rule in force for the entries of `folder` (relative, with `/`; "" for the root): the root's first,
   * deeper files' after, so theirs win. Worked out once per folder; a folder without a `.gitignore` shares its parent's.
   */
  rulesIn(folder: string): readonly GitignoreRule[] {
    let chain = this.chains.get(folder);
    if (!chain) {
      const parent = folder === "" ? undefined : this.rulesIn(folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "");
      const own = this.rulesOf(folder);
      chain = parent === undefined ? own : own.length === 0 ? parent : [...parent, ...own];
      this.chains.set(folder, chain);
    }
    return chain;
  }

  /**
   * Whether one entry is ignored, given that its folder is not. This is what
   * a walk asks as it goes down: `path` relative to the root, with `/`.
   */
  ignoresEntry(path: string, isDir: boolean): boolean {
    const slash = path.lastIndexOf("/");
    if (isDir && path.slice(slash + 1) === ".git") return true;
    return matchRules(this.rulesIn(slash < 0 ? "" : path.slice(0, slash)), path, isDir) === true;
  }

  /**
   * Whether a path (relative to the root, with `/`) is ignored: itself, or
   * any folder on the way to it, as git sees it.
   */
  ignores(path: string, isDir: boolean): boolean {
    const parts = path.split("/").filter((part) => part !== "" && part !== ".");
    for (let depth = 1; depth <= parts.length; depth++) {
      const last = depth === parts.length;
      if (this.ignoresEntry(parts.slice(0, depth).join("/"), last ? isDir : true)) return true;
    }
    return false;
  }
}
