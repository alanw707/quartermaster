import { addDraftRoutes } from "./drafts-api.ts";
import { addProjectRoutes } from "./projects-api.ts";
import { addSidebarRoutes } from "./sidebar.ts";
import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { recentFolders } from "../recent-folders.ts";
import { loadSettings } from "../settings.ts";
import { defaultModel } from "../model-roles.ts";
import { json, type Router } from "./router.ts";

/**
 * What the new-session form starts from (milestone four, ticket 08):
 *
 *   GET /api/folders/recent           { folders: string[] }: the folders sessions were last started in, most recent first,
 *                                     at most 10, those that no longer exist left out (`src/recent-folders.ts`)
 *   GET /api/start-defaults[?cwd=]    { provider, model, permissionLevel, thinking, sources: { provider, model, permissionLevel, thinking } }:
 *                                     the settings' defaults (`loadSettings`); with `cwd`, a full path to an existing
 *                                     folder, that project's `.quartermaster/config.json` applies too. `provider` and
 *                                     `model` are null when no layer sets them; `models.pin`, else the `implement` role
 *                                     (`models.roles`), comes before them (milestone twelve). A broken config file answers 400
 *                                     `{ error, file }`.
 */
export function addStartRoutes(router: Router): void {
  addSidebarRoutes(router);
  addProjectRoutes(router);
  addDraftRoutes(router);
  router.get("/api/folders/recent", () => json({ folders: recentFolders() }));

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
      thinking: settings.thinking,
      sources: { provider: sources.provider, model: sources.model, permissionLevel: sources.permissionLevel, thinking: sources.thinking },
    });
  });
}
