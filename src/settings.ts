import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { replaceFile } from "./file-update.ts";
import { jsonFault } from "./json-position.ts";
import { qmHome } from "./paths.ts";
import { PERMISSION_LEVELS, type PermissionLevel } from "./permissions.ts";
import { type Budget, type BudgetSettings } from "./budgets.ts";
import { checkListProblem, filledCheck, mergeChecks, type CheckConfig } from "./checks/config.ts";
import { APPEARANCE_SCHEMA } from "./appearance.ts";
import { type Settings, DEFAULT_SETTINGS, type SettingSource } from "./settings-defaults.ts";
import { type Check, type Schema, SCHEMA, type SettingKey, SETTING_KEYS } from "./settings-schema.ts";
export * from "./settings-defaults.ts";
export * from "./settings-schema.ts";

// ------------------------------------------------------------------- files

/** The folder in a project that holds its Quartermaster files. */
export const PROJECT_FOLDER = ".quartermaster";

/** The user's config file: `<Quartermaster home>/config.json`. */
export function userConfigPath(): string {
  return join(qmHome(), "config.json");
}

/** A project's config file: `<folder>/.quartermaster/config.json`. */
export function projectConfigPath(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "config.json");
}

/**
 * How a project file is listed in `session_start.projectFiles`: its path
 * relative to the session's folder, with forward slashes on every system.
 */
export function projectFileName(...parts: string[]): string {
  return [PROJECT_FOLDER, ...parts].join("/");
}

/** A config file that cannot be used: not JSON, not an object, or a setting of the wrong kind. The message names the file. */
export class ConfigError extends Error {
  constructor(
    readonly file: string,
    what: string,
  ) {
    super(`the config file ${file} ${what}`);
  }
}

// ------------------------------------------------------------------ loader

/** A key in a config file that no setting has. It is kept, and has no effect. */
export type UnknownSetting = { key: string; value: unknown; source: "user" | "project"; file: string };

export type LoadedSettings = {
  /** Explicit new-session selection, never read from config.json. */
  bot?: import("./bot-names.ts").BotName;
  /** Set by the interactive lead startup only, never from a settings file. */
  setupShell?: boolean;
  /** The values in effect. */
  settings: Settings;
  /** Where each value in effect came from. */
  sources: Record<SettingKey, SettingSource>;
  /** The config files of each layer, whether or not they exist. `project` is undefined when no folder was given. */
  files: { user: string; project?: string };
  /**
   * The project files these settings used, as `session_start.projectFiles`
   * lists them: `.quartermaster/config.json` when the folder has one.
   */
  projectFiles: string[];
  /** Keys no setting has, every layer's, kept with their values. */
  unknown: UnknownSetting[];
  /** One warning line per file with unknown keys, for a client to show once. */
  notices: string[];
};

type Json = Record<string, unknown>;

/** One config file as written; undefined when it does not exist. Throws a `ConfigError` for a file that is not a JSON object. */
export function readConfig(file: string): Json | undefined {
  if (!existsSync(file)) return undefined;
  // Editors on Windows may begin a file with a byte-order mark, which is not JSON.
  const text = readFileSync(file, "utf8").replace(/^﻿/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const fault = jsonFault(text);
    const where = fault ? ` at line ${fault.line}, column ${fault.column}: ${fault.reason}` : `: ${(error as Error).message}`;
    throw new ConfigError(file, `is not valid JSON${where}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ConfigError(file, "is not a JSON object of settings");
  return parsed as Json;
}

const USER_ONLY = new Map([
  ["agents.providers", "Allow other providers"],
  ["agents.strengths", "Choose models for each strength"],
  ["agents.enabled", "Enable agents"],
  ["agents.off", "Hide agents"],
  ["memory.integrity", "Choose Memory Integrity"],
  ["desktop.autoCollapseOutput", "Choose command output behavior"],
  ["desktop.graphics", "Choose graphics"],
  ["desktop.control", "Enable local Windows desktop control"],
  ["desktop.suggestions", "Choose suggested messages"],
  ["desktop.zoom", "Choose the size"],
  ...Object.keys(APPEARANCE_SCHEMA).map((key) => [`desktop.appearance.${key}`, "Choose your appearance"] as [string, string]),
  ["models.auto", "Approve automatic routing"],
  ["projectFolder", "Choose the default project folder"],
  ["sandbox", "Choose the sandbox"],
]);

/** One policy for project config on disk (notice) and Settings saves (refusal). */
export function projectSettingProblem(user: Settings, key: SettingKey, value: unknown): string | undefined {
  if (key === "workers.allowedModels" && user.workers.allowedModels &&
      (!Array.isArray(value) || value.some(model => !user.workers.allowedModels!.includes(model)))) {
    return "Ignored project workers.allowedModels. A project can only narrow your list.";
  }
  const instruction = USER_ONLY.get(key);
  if (instruction) return `Ignored project ${key}. ${instruction} in your user settings.`;
  if (key === "models.pin" && user.models.pin && user.models.auto?.length)
    return "Kept your pinned model. Only user settings can unpin a model for Auto.";
  // Required checks run under this level; Improvements can rewrite user-level files.
  if (key === "permissionLevel" && PERMISSION_LEVELS.indexOf(value as PermissionLevel) > PERMISSION_LEVELS.indexOf(user.permissionLevel))
    return `Kept permissionLevel ${user.permissionLevel}. The project asks for ${value as string}; choose it in your user settings or with --permissions.`;
  // A project may narrow the skills the user loads automatically, never add one (issue #101).
  if (key === "skills.alwaysOn") {
    const added = projectAlwaysOn(user, value).ignored;
    if (added.length) return `Ignored project skills.alwaysOn names: ${added.join(", ")}. Only your user settings load skills automatically.`;
  }
  if (key === "retro.autoApply" && value === true && !user.retro.autoApply)
    return "Ignored project retro.autoApply. Choose automatic Improvements in your user settings.";
  if (key.startsWith("budgets.")) {
    const limit = user.budgets[key.slice("budgets.".length) as keyof BudgetSettings];
    const proposed = value as Budget | null;
    if (limit?.hard && (!proposed?.hard || proposed.unit !== limit.unit ||
      !!proposed.notional !== !!limit.notional || proposed.amount > limit.amount))
      return `Kept your hard limit for ${key}. The project setting would weaken or replace it.`;
  }
  return undefined;
}

/** A project's `skills.alwaysOn` against the user's: the names it may keep, in the project's order, and those it may not add. */
export function projectAlwaysOn(user: Settings, value: unknown): { kept: string[]; ignored: string[] } {
  const names = Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
  return { kept: names.filter((name) => user.skills.alwaysOn.includes(name)), ignored: names.filter((name) => !user.skills.alwaysOn.includes(name)) };
}

/**
 * Load the settings for a session in `cwd` (or, without it, the defaults and
 * the user's file only). Reads the files afresh on every call. Throws a
 * `ConfigError` naming the file when one cannot be used.
 */
export function loadSettings(cwd?: string): LoadedSettings {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const sources = Object.fromEntries(SETTING_KEYS.map((key) => [key, "default"])) as Record<SettingKey, SettingSource>;
  const unknown: UnknownSetting[] = [];
  const notices: string[] = [];
  const user = userConfigPath();
  const project = cwd === undefined ? undefined : projectConfigPath(cwd);
  const projectFiles: string[] = [];

  const layers: { source: "user" | "project"; file: string }[] = [{ source: "user", file: user }];
  // A session in the folder that holds the Quartermaster home (`~` for `~/.quartermaster`) would
  // read the user's file twice, as both layers; it counts once, as the user's.
  if (project !== undefined && resolve(project).toLowerCase() !== resolve(user).toLowerCase()) layers.push({ source: "project", file: project });

  for (const { source, file } of layers) {
    const config = readConfig(file);
    if (!config) continue;
    // `checks` given as the list itself stands for `checks.list`.
    if (Array.isArray(config.checks)) {
      const wrong = checkListProblem(config.checks);
      if (wrong) throw new ConfigError(file, `has a "checks" that ${wrong}`);
      config.checks = { list: config.checks };
    }
    if (source === "project") projectFiles.push(projectFileName("config.json"));
    const strangers: string[] = [];
    const apply = (values: Json, schema: Schema, target: Json, prefix: string) => {
      for (const [key, value] of Object.entries(values)) {
        const path = prefix + key;
        const node = Object.hasOwn(schema, key) ? schema[key] : undefined;
        if (node === undefined) {
          unknown.push({ key: path, value, source, file });
          strangers.push(path);
        } else if (typeof node === "function") {
          // User-only fields in a project are ignored even when malformed.
          if (source !== "project" || !USER_ONLY.has(path)) {
            const wrong = node(value);
            if (wrong) throw new ConfigError(file, `has a "${path}" that ${wrong}`);
          }
          if (source === "project" && path === "skills.alwaysOn") {
            // Narrowed, not ignored: the names the user chose stay as the project lists them.
            const ignored = projectSettingProblem(settings, path, value);
            if (ignored) notices.push(ignored);
            target[key] = projectAlwaysOn(settings, value).kept;
            sources[path] = source;
            continue;
          }
          if (source === "project") {
            const ignored = projectSettingProblem(settings, path as SettingKey, value);
            if (ignored) {
              notices.push(ignored);
              continue;
            }
          }
          // The checks merge by name (checks/config.ts); every other value replaces the one before it.
          target[key] =
            path === "checks.list"
              ? mergeChecks(target[key] as CheckConfig[], (value as Record<string, unknown>[]).map(filledCheck))
              : value;
          sources[path as SettingKey] = source;
        } else {
          if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError(file, `has a "${path}" that is not an object`);
          apply(value as Json, node, target[key] as Json, `${path}.`);
        }
      }
    };
    apply(config, SCHEMA, settings as unknown as Json, "");
    if (strangers.length > 0) {
      notices.push(
        `warning: the config file ${file} has ${strangers.length === 1 ? "a setting" : "settings"} Quartermaster does not know, ` +
          `kept and with no effect: ${strangers.map((key) => `"${key}"`).join(", ")}`,
      );
    }
  }
  return { settings, sources, files: { user, ...(project !== undefined ? { project } : {}) }, projectFiles, unknown, notices };
}

// ------------------------------------------------------------------ writer

/** Whether `key` names a setting. */
export function isSettingKey(key: string): key is SettingKey {
  return (SETTING_KEYS as string[]).includes(key);
}

/** A setting's value in one config file's JSON, by its dotted key; undefined when the file does not set it. */
export function valueAt(config: Json | undefined, key: SettingKey): unknown {
  let node: unknown = config;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || Array.isArray(node) || !Object.hasOwn(node, part)) return undefined;
    node = (node as Json)[part];
  }
  return node;
}

/** A setting's built-in default. */
export function defaultOf(key: SettingKey): unknown {
  return valueAt(DEFAULT_SETTINGS as unknown as Json, key);
}

/** What is wrong with `value` for setting `key`, as "is not ..." (the loader's words), or undefined when it is right. */
export function settingProblem(key: SettingKey, value: unknown): string | undefined {
  let node: Check | Schema = SCHEMA;
  for (const part of key.split(".")) node = (node as Schema)[part]!;
  return (node as Check)(value);
}

/**
 * Set one setting in one config file, or clear it (`value` undefined), keeping
 * every other key, the unknown ones included, in their order. The file is
 * written as 2-space JSON with a final newline; a section left empty by a
 * clear is removed. The file and its folder are made when a value is set;
 * clearing a value from a file that does not exist changes nothing.
 *
 * Throws an `Error` saying why for a value of the wrong kind (nothing is
 * written), and a `ConfigError` for a file that cannot be used as it is.
 */
export function writeSetting(file: string, key: SettingKey, value: unknown): void {
  writeSettings(file, [[key, value]]);
}

/**
 * `writeSetting` for several keys at once: every value is checked before
 * anything is written, and the file is written once, so it holds all of the
 * changes or none of them.
 */
export function writeSettings(file: string, changes: readonly (readonly [SettingKey, unknown])[]): void {
  for (const [key, value] of changes) {
    if (value === undefined) continue;
    const wrong = settingProblem(key, value);
    if (wrong) throw new Error(`"${key}" cannot be ${JSON.stringify(value)}: it ${wrong}`);
  }
  const config = readConfig(file);
  const json = config ?? {};
  let changed = false;
  for (const [key, value] of changes) changed = applySetting(file, json, key, value) || changed;
  if (!changed) return;
  mkdirSync(dirname(file), { recursive: true });
  // Whole or not at all to a reader, and tried again while Windows says one has it open.
  replaceFile(file, JSON.stringify(json, null, 2) + "\n", 0o666);
}

/** Sets or clears one key in a parsed config; whether anything changed. */
function applySetting(file: string, json: Json, key: string, value: unknown): boolean {
  const parts = key.split(".");
  const leaf = parts.pop()!;
  // The sections on the way, made when setting; each must be an object.
  const trail: Json[] = [json];
  for (const [i, part] of parts.entries()) {
    const parent = trail.at(-1)!;
    const section = parent[part];
    if (section === undefined) {
      if (value === undefined) return false;
      parent[part] = {};
    } else if (typeof section !== "object" || section === null || Array.isArray(section)) {
      throw new ConfigError(file, `has a "${parts.slice(0, i + 1).join(".")}" that is not an object`);
    }
    trail.push(parent[part] as Json);
  }
  if (value === undefined) {
    if (!Object.hasOwn(trail.at(-1)!, leaf)) return false;
    delete trail.at(-1)![leaf];
    // Sections the clear left empty go too, innermost first.
    for (let i = parts.length - 1; i >= 0; i--) {
      if (Object.keys(trail[i + 1]!).length > 0) break;
      delete trail[i]![parts[i]!];
    }
  } else {
    trail.at(-1)![leaf] = value as Json[string];
  }
  return true;
}
