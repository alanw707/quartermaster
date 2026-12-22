import { addDraftRoutes } from "./drafts-api.ts";
import { addProjectRoutes } from "./projects-api.ts";
import { addSidebarRoutes } from "./sidebar.ts";
import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { recentFolders } from "../recent-folders.ts";
import { loadSettings } from "../settings.ts";
import { defaultProjectFolder } from "../project-home.ts";
import { defaultModel } from "../model-roles.ts";
import { json, type Router } from "./router.ts";

/**
 * What the new-session form starts from (milestone four, ticket 08):
 *
 *   GET /api/folders/recent           { folders: string[] }: the folders sessions were last started in, most recent first,
 *                                     at most 10, those that no longer exist left out (`src/recent-folders.ts`)
 *   GET /api/folders/check?cwd=       { exists: true } or { exists: false, problem }: whether `cwd` is a full path to a
 *                                     folder that can be opened (`folderProblem`). Settings' Load asks it; a broken
 *                                     config file there is the sections' to report, not a reason to refuse the folder.
 *   GET /api/start-defaults[?cwd=]    { provider, model, permissionLevel, sandbox, thinking, projectFolder, sources: { provider, model, permissionLevel, thinking } }:
 *                                     the settings' defaults (`loadSettings`); with `cwd`, a full path to an existing
 *                                     folder, that project's `.quartermaster/config.json` applies too. `provider` and
 *                                     `model` are null when no layer sets them; `models.pin`, else the `implement` role
 *                                     (`models.roles`), comes before them (milestone twelve). `projectFolder` is
 *                                     where a session works when no project is chosen (`src/project-home.ts`). A broken config file answers 400
 *                                     `{ error, file }`.
 */
/**
 * Why `cwd` cannot be worked in, as the forms show it: not a full path, or not a folder this process can open
 * (one it cannot read counts as missing). Undefined when it can. A stat only: no git, no config read.
 */
export function folderProblem(cwd: string): string | undefined {
  if (!cwd || !isAbsolute(cwd)) return "Name the project folder by its full path.";
  try {
    if (existsSync(cwd) && statSync(cwd).isDirectory()) return undefined;
  } catch {
    // Unreadable: said as missing.
  }
  return `The folder ${cwd} does not exist or cannot be opened.`;
}

export function addStartRoutes(router: Router): void {
  addSidebarRoutes(router);
  addProjectRoutes(router);
  addDraftRoutes(router);
  router.get("/api/folders/recent", () => json({ folders: recentFolders() }));
  router.get("/api/folders/check", ({ url }) => {
    const problem = folderProblem(url.searchParams.get("cwd") ?? "");
    return json(problem ? { exists: false, problem } : { exists: true });
  });

  router.get("/api/start-defaults", ({ url }) => {
    const cwd = url.searchParams.get("cwd") ?? "";
    const folder = cwd && isAbsolute(cwd) && existsSync(cwd) && statSync(cwd).isDirectory() ? cwd : undefined;
    const { settings, sources } = loadSettings(folder);
    // The pin, else the implement role, else provider and model (milestone twelve, ADR-0026).
    const routed = defaultModel(settings);
    return json({
      provider: routed?.provider ?? settings.provider,
      model: routed?.model ?? settings.model,
      permissionLevel: settings.permissionLevel,
      sandbox: settings.sandbox,
      thinking: settings.thinking,
      projectFolder: defaultProjectFolder(settings),
      sources: { provider: sources.provider, model: sources.model, permissionLevel: sources.permissionLevel, thinking: sources.thinking },
    });
  });
}
