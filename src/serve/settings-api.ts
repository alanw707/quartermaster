import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { loadRules, removeRule, ruleProblem, type PermissionRule } from "../permission-rules.ts";
import { copyBuiltinPrompt, previewPrompts, promptFiles, PromptFileExists } from "../prompt-preview.ts";
import { findInstructionFiles } from "../prompts.ts";
import { qmHome } from "../paths.ts";
import { PERMISSION_LEVELS } from "../permissions.ts";
import { PROVIDERS } from "../gateway.ts";
import { DENSITIES, DESIGNS, MARK_STYLES, MESSAGE_STYLES, MODES, STEP_STYLES } from "../appearance.ts";
import { ZOOMS } from "../zoom.ts";
import {
  defaultOf,
  isSettingKey,
  settingProblem,
  loadSettings,
  PROJECT_FOLDER,
  projectSettingProblem,
  readConfig,
  SETTING_KEYS,
  SHELLS,
  THINKING_LEVELS,
  TOOL_INTERFACES,
  valueAt,
  writeSettings,
  type SettingKey,
} from "../settings.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * The Settings screen's routes (milestone four, ticket 12). Every one reads
 * the files afresh: nothing is cached across requests, so a hand edit shows
 * at the next load. Writes go to the files the engine reads, never anywhere
 * else. `cwd`, where taken, is a full path to an existing folder; without it
 * only the user's layer applies.
 *
 *   GET    /api/config[?cwd=]          the settings in effect, each with its source and each layer's own value (`ConfigView`)
 *   POST   /api/config                 { key, layer: "user" | "project", cwd?, value } sets one key at one layer;
 *                                      { key, layer, cwd?, clear: true } removes it. { changes: [{ key, value | clear }, ...], layer, cwd? }
 *                                      writes several keys at once, all of them or none. Answers the new `ConfigView`.
 *                                      400 for an unknown key, a value of the wrong kind (saying why) or a broken file.
 *   GET    /api/prompts/preview?cwd=   what a new session in `cwd` would be sent (`PromptPreview`, prompt-preview.ts)
 *   POST   /api/prompts/copy           { name, layer, cwd? } copies a built-in prompt file to the user's or the
 *                                      project's prompts folder: 201 { file }; 409 when the file is already there
 *   GET    /api/permission-rules[?cwd=]   { rules: [{ tool, prefix?, source, file }], files }, the user's first
 *   DELETE /api/permission-rules      { tool, prefix?, source: "user" | "project", cwd? } removes the rule from that
 *                                      layer's file: the new list; 404 when the file does not have it
 *   POST   /api/files/open             { path, cwd? } opens one of the files Settings shows for `cwd` (config,
 *                                      prompt, APPEND_SYSTEM.md, instruction and rule files) in the system's default
 *                                      app for it (`QM_OPEN_COMMAND`, when set, instead): 200 { opened }; 404 for
 *                                      any other path or a file that does not exist
 *
 * A config or rule file that cannot be used answers 400 `{ error, file }` (the router's `ConfigError` rule).
 */

type Layer = "user" | "project";

/** How the screen edits a setting: a choice of values, a line of text (empty for null), or a JSON value. */
type Input = { kind: "choice"; choices: unknown[] } | { kind: "text" } | { kind: "json" };

function inputOf(key: SettingKey): Input {
  switch (key) {
    case "provider":
      return { kind: "choice", choices: [null, ...PROVIDERS] };
    case "thinking":
      return { kind: "choice", choices: [...THINKING_LEVELS] };
    case "tools.interface":
      return { kind: "choice", choices: [...TOOL_INTERFACES] };
    case "retro.auto":
      return { kind: "choice", choices: ["end", "off"] };
    case "desktop.graphics":
      return { kind: "choice", choices: ["smooth", "system"] };
    case "desktop.zoom":
      return { kind: "choice", choices: [...ZOOMS] };
    case "desktop.appearance.design":
      return { kind: "choice", choices: [...DESIGNS] };
    case "desktop.appearance.mode":
      return { kind: "choice", choices: [...MODES] };
    case "desktop.appearance.density":
      return { kind: "choice", choices: [...DENSITIES] };
    case "desktop.appearance.messages":
      return { kind: "choice", choices: [...MESSAGE_STYLES] };
    case "desktop.appearance.steps":
      return { kind: "choice", choices: [...STEP_STYLES] };
    case "desktop.appearance.marks":
      return { kind: "choice", choices: [...MARK_STYLES] };
    case "desktop.appearance.accent":
      return { kind: "text" };
    case "contextPolicy":
      return { kind: "choice", choices: ["full", "balanced", "maximum"] };
    case "permissionLevel":
      return { kind: "choice", choices: [...PERMISSION_LEVELS] };
    case "shell":
      return { kind: "choice", choices: [...SHELLS] };
    case "model":
    case "models.pin":
    case "projectFolder":
      return { kind: "text" };
  }
  return typeof defaultOf(key) === "boolean" ? { kind: "choice", choices: [true, false] } : { kind: "json" };
}

/** A folder from a query or a body: a full path to an existing folder, or undefined when none is given. */
function folderOf(given: unknown): string | undefined {
  if (given === undefined || given === null || given === "") return undefined;
  if (typeof given !== "string" || !isAbsolute(given) || !existsSync(given) || !statSync(given).isDirectory()) {
    throw new ApiError(400, `cwd must be a full path to an existing folder: ${String(given)}`);
  }
  return given;
}

const layerOf = (given: unknown): Layer => {
  if (given !== "user" && given !== "project") throw new ApiError(400, 'layer must be "user" or "project"');
  return given;
};

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => undefined);
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ApiError(400, "the body must be a JSON object");
  return body as Record<string, unknown>;
}

/** The settings for `cwd`, as the screen shows them. */
function configView(cwd: string | undefined) {
  const loaded = loadSettings(cwd);
  const user = readConfig(loaded.files.user);
  const project = loaded.files.project !== undefined && loaded.projectFiles.length > 0 ? readConfig(loaded.files.project) : undefined;
  return {
    cwd: cwd ?? null,
    windowGraphics: process.env.QM_APP_PID ? process.env.QM_WINDOW_GRAPHICS : undefined,
    files: loaded.files,
    exists: { user: existsSync(loaded.files.user), ...(loaded.files.project !== undefined ? { project: loaded.projectFiles.length > 0 } : {}) },
    settings: SETTING_KEYS.map((key) => {
      const layers: { default: unknown; user?: unknown; project?: unknown } = { default: defaultOf(key) };
      const fromUser = valueAt(user, key);
      if (fromUser !== undefined) layers.user = fromUser;
      const fromProject = valueAt(project, key);
      if (fromProject !== undefined) layers.project = fromProject;
      return { key, value: valueAt(loaded.settings as never, key), source: loaded.sources[key], layers, input: inputOf(key) };
    }),
    unknown: loaded.unknown,
    notices: loaded.notices,
  };
}

function rulesView(cwd: string | undefined) {
  const loaded = loadRules(cwd);
  return {
    cwd: cwd ?? null,
    files: loaded.files,
    rules: loaded.rules.map(({ rule, source, file }) => ({ ...rule, source, file })),
  };
}

const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/** Every file Settings shows for `cwd`, which it may open. */
function shownFiles(cwd: string | undefined): string[] {
  const files = [join(qmHome(), "config.json"), join(qmHome(), "permissions.json"), join(qmHome(), "APPEND_SYSTEM.md")];
  if (cwd !== undefined) {
    files.push(join(cwd, PROJECT_FOLDER, "config.json"), join(cwd, PROJECT_FOLDER, "permissions.json"), join(cwd, PROJECT_FOLDER, "APPEND_SYSTEM.md"));
    for (const file of promptFiles(cwd)) files.push(file.user.path, file.project.path);
    for (const file of findInstructionFiles(cwd)) files.push(file.path);
  }
  return files;
}

/** A command line split into words, plain or quoted: `"C:\Program Files\x.exe" --wait`. */
const commandWords = (command: string) => [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);

/**
 * The command that opens `file` in the system's app for it. On Windows it
 * is ShellExecute's "open" through rundll32: a file type with no app set
 * (`.md` on a fresh machine) gets Windows' "How do you want to open this
 * file?" picker, where `explorer.exe <file>` silently did nothing (found in
 * ticket 13's manual check). No shell parses the path.
 */
export function openCommand(file: string, platform: NodeJS.Platform = process.platform, custom = process.env.QM_OPEN_COMMAND?.trim()): string[] {
  if (custom) return [...commandWords(custom), file];
  if (platform === "win32") return ["rundll32.exe", "shell32.dll,ShellExec_RunDLL", file];
  return platform === "darwin" ? ["open", file] : ["xdg-open", file];
}

/** Open a file in the system's default app for it, or with `QM_OPEN_COMMAND` when set. Not waited for. */
function openFile(file: string): void {
  const command = openCommand(file);
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  child.unref();
}

export function addSettingsRoutes(router: Router): void {
  router.get("/api/config", ({ url }) => json(configView(folderOf(url.searchParams.get("cwd")))));

  router.post("/api/config", async ({ request }) => {
    const body = await bodyOf(request);
    const layer = layerOf(body.layer);
    const cwd = folderOf(body.cwd);
    if (layer === "project" && cwd === undefined) throw new ApiError(400, "a project value needs cwd, the project's folder");
    // One key, or several as `changes`, written together: all of them or none.
    if (Object.hasOwn(body, "changes") && Object.hasOwn(body, "key")) throw new ApiError(400, 'give either "key" or "changes", not both');
    if (Object.hasOwn(body, "changes") && !Array.isArray(body.changes)) throw new ApiError(400, "changes must be a list of { key, value } or { key, clear: true }");
    const asked: Record<string, unknown>[] = Array.isArray(body.changes) ? body.changes : [body];
    if (asked.length === 0) throw new ApiError(400, "changes is empty");
    const changes: [SettingKey, unknown][] = [];
    for (const change of asked) {
      const key = change?.key;
      if (typeof key !== "string" || !isSettingKey(key)) throw new ApiError(400, typeof change !== "object" || change === null ? "each change must be { key, value } or { key, clear: true }" : `there is no setting named ${JSON.stringify(key)}`, typeof key === "string" ? { key } : undefined);
      const clear = change.clear === true;
      if (!clear && !Object.hasOwn(change, "value")) throw new ApiError(400, `give ${JSON.stringify(key)} a "value", or "clear": true`, { key });
      if (!clear && layer === "project") {
        const problem = projectSettingProblem(loadSettings().settings, key, change.value);
        if (problem) throw new ApiError(400, problem, { key });
      }
      // Checked here as well as when written, so the error names the key that is wrong.
      const wrong = clear ? undefined : settingProblem(key, change.value);
      if (wrong) throw new ApiError(400, `"${key}" cannot be ${JSON.stringify(change.value)}: it ${wrong}`, { key });
      changes.push([key, clear ? undefined : change.value]);
    }
    // A write that fails after every check names its key only when there is one: in a batch, the message says which.
    const only = changes.length === 1 ? { key: changes[0]![0] } : undefined;
    const file = layer === "user" ? loadSettings().files.user : loadSettings(cwd).files.project!;
    try {
      writeSettings(file, changes);
    } catch (error) {
      if (error instanceof Error && error.constructor === Error) throw new ApiError(400, error.message, only);
      throw error;
    }
    return json(configView(cwd));
  });

  router.get("/api/prompts/preview", async ({ url }) => {
    const cwd = folderOf(url.searchParams.get("cwd"));
    if (cwd === undefined) throw new ApiError(400, "cwd is needed: the folder a new session would start in");
    return json(await previewPrompts(cwd, undefined, true));
  });

  router.post("/api/prompts/copy", async ({ request }) => {
    const body = await bodyOf(request);
    const layer = layerOf(body.layer);
    const cwd = folderOf(body.cwd);
    if (typeof body.name !== "string") throw new ApiError(400, "name must be a prompt file's name, such as SYSTEM.md");
    if (layer === "project" && cwd === undefined) throw new ApiError(400, "a project copy needs cwd, the project's folder");
    try {
      return json({ file: copyBuiltinPrompt(body.name, layer, cwd) }, 201);
    } catch (error) {
      if (error instanceof PromptFileExists) throw new ApiError(409, error.message, { file: error.file });
      throw new ApiError(400, (error as Error).message);
    }
  });

  router.get("/api/permission-rules", ({ url }) => json(rulesView(folderOf(url.searchParams.get("cwd")))));

  router.add("DELETE", "/api/permission-rules", async ({ request }) => {
    const body = await bodyOf(request);
    const source = layerOf(body.source ?? body.layer);
    const cwd = folderOf(body.cwd);
    if (source === "project" && cwd === undefined) throw new ApiError(400, "a project rule needs cwd, the project's folder");
    const rule: PermissionRule = body.prefix === undefined ? { tool: body.tool as string } : { tool: body.tool as string, prefix: body.prefix as string };
    const problem = ruleProblem(rule);
    if (problem) throw new ApiError(400, `the rule ${JSON.stringify(rule)} ${problem}`);
    const files = loadRules(cwd).files;
    const file = source === "user" ? files.user : files.project!;
    if (!removeRule(file, rule)) throw new ApiError(404, `${file} has no rule ${JSON.stringify(rule)}`);
    return json(rulesView(cwd));
  });

  router.post("/api/files/open", async ({ request }) => {
    const body = await bodyOf(request);
    const cwd = folderOf(body.cwd);
    const path = body.path;
    if (typeof path !== "string" || !isAbsolute(path)) throw new ApiError(400, "path must be a full path");
    const known = shownFiles(cwd).some((file) => samePath(file, path));
    if (!known || !existsSync(path) || !statSync(path).isFile()) throw new ApiError(404, `not a file Settings shows: ${path}`);
    openFile(path);
    return json({ opened: path });
  });
}
