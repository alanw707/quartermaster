import { journalPending, validRestoreId } from "./restore-trash.ts";
import { historyRead, recoverTrash } from "./history.ts";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, parse, resolve } from "node:path";
import { storageInventory } from "./storage.ts";
import { replaceFile, withFileLock } from "../file-update.ts";
import { qmHome } from "../paths.ts";
import { recordPaths } from "../sessions.ts";
import { samePath } from "../workspace.ts";
import { worktreesListing } from "../worktrees-cli.ts";
import { ApiError, json, type Router } from "./router.ts";

type Story = { id: string; text: string; source: string; done: boolean; sessions: string[] };
type Project = { id: string; name: string; folders: string[]; identities?: Record<string, string>; stories: Story[] };
export type Projects = { revision: number; home: string; projects: Project[] };
const store = () => join(qmHome(), "projects.json");

function read(): Projects {
  if (!existsSync(store())) return { revision: 0, home: join(qmHome(), "projects"), projects: [] };
  return JSON.parse(readFileSync(store(), "utf8"));
}
function field(input: unknown, max = 512) {
  if (typeof input !== "string" || !input.trim() || input.length > max || input.includes("\0")) throw new ApiError(400, "Enter a valid value.");
  return input.trim();
}
function folder(input: unknown) {
  const path = field(input, 32768);
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new ApiError(400, "Choose an existing folder by full path.");
  return resolve(path);
}
// A path can be reused by an unrelated checkout. Follow only the same directory
// on a volume that provides stable file IDs; copies require a deliberate new link.
function identity(path: string): string | undefined {
  const info = statSync(path, {bigint:true});
  if (!info.isDirectory() || !info.ino) return undefined;
  return [info.dev, info.ino, info.birthtimeNs].join(":");
}
function folderState(path: string) {
  try {
    return statSync(path).isDirectory() ? "Available" : "Not a folder";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return "Access denied";
    if (code !== "ENOENT" && code !== "ENOTDIR") return "Unable to inspect";
    try { statSync(parse(path).root); } catch { return "Drive or share unavailable"; }
    return "Path not found — check location";
  }
}
function save(data: Projects) {
  data.revision++;
  mkdirSync(qmHome(), { recursive: true });
  replaceFile(store(), JSON.stringify(data));
  return json(data);
}

/** Explicit links only. A story is never dispatched automatically or fetched from its source. */
export function addProjectRoutes(router: Router) {
  router.get("/api/projects", () => json(read()));
  router.post("/api/projects", async ({request}) => {
    const input = await request.json() as Record<string, unknown>;
    if (!input || typeof input !== "object") throw new ApiError(400, "Expected a project change.");
    return withFileLock(store(), () => change(input));
  });
  function change(input: Record<string, unknown>) {
    const data = read();
    if (data.revision !== input.revision) return json({ error: "Projects changed. Refresh before saving.", reason: "stale-projects" }, 409);
    if (input.action === "home") data.home = folder(input.path);
    else if (input.action === "create") {
      const name = field(input.name, 120);
      if (data.projects.some(p => p.name.toLowerCase() === name.toLowerCase())) throw new ApiError(409, "Name already in use.");
      data.projects.unshift({ id: crypto.randomUUID(), name, folders: [], stories: [] });
    } else {
      const p = data.projects.find(p => p.id === input.project);
      if (!p) throw new ApiError(404, "Project not found.");
      const identities = p.identities ??= {};
      switch (input.action) {
        case "workspace": {
          // The random project id is generated locally, never derived from a pasted name.
          if (!/^[0-9a-f-]{36}$/.test(p.id)) throw new ApiError(400, "Invalid project id.");
          const path = join(data.home, p.id);
          if (existsSync(path)) throw new ApiError(409, "Workspace already exists. Link it instead.");
          mkdirSync(path, {recursive: true});
          const key = identity(path);
          if (key) identities[path] = key;
          p.folders.push(path);
          break;
        }
        case "link": {
          const path = folder(input.path);
          if (p.folders.some(f => samePath(f, path))) throw new ApiError(409, "Already linked.");
          const key = identity(path);
          if (input.previous !== undefined) {
            const index = p.folders.indexOf(field(input.previous, 32768));
            if (index === -1) throw new ApiError(409, "Folder no longer linked.");
            const old = p.folders[index]!;
            if (!key || identities[old] !== key) throw new ApiError(409, "Cannot confirm this is the original folder. To use a different folder, link it separately.");
            delete identities[old];
            p.folders[index] = path;
          } else p.folders.push(path);
          if (key) identities[path] = key;
          break;
        }
        case "unlink": {
          const path = field(input.path, 32768);
          p.folders = p.folders.filter(f => f !== path);
          delete identities[path];
          break;
        }
        case "story": {
          const source = input.source ? field(input.source, 2048) : "";
          if (source && p.stories.some(s => s.source === source)) throw new ApiError(409, "This source is already linked.");
          p.stories.unshift({ id: crypto.randomUUID(), text: field(input.text, 32000), source, done: false, sessions: [] });
          break;
        }
        case "toggle": case "attach": {
          const story = p.stories.find(s => s.id === input.story);
          if (!story) throw new ApiError(404, "Story not found.");
          if (input.action === "toggle") story.done = !story.done;
          else {
            const session = field(input.session);
            if (!/^[a-z0-9-]+$/i.test(session) || !recordPaths().some(path => basename(path, ".jsonl") === session)) throw new ApiError(404, "Session unavailable.");
            if (!story.sessions.includes(session)) story.sessions.push(session);
          }
          break;
        }
        default: throw new ApiError(400, "Unknown action.");
      }
    }
    return save(data);
  }
  router.post("/api/maintenance/empty-trash", async ({ request }) => {
    const body = await request.json().catch(() => null) as { revision?: unknown; confirmation?: unknown } | null;
    if (!body || typeof body !== "object" || (body.revision !== undefined &&
        (typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision) || body.confirmation !== "EMPTY"))) {
      throw new ApiError(400, "Review all of Trash and type EMPTY to confirm.");
    }
    const result = await recoverTrash({ mode: "empty-trash", home: qmHome(), revision: body.revision });
    if (!result || typeof result !== "object") throw new ApiError(503, "Refresh storage to check the result.");
    if ("problem" in result && result.problem) throw new ApiError(409, result.problem);
    return json(result);
  });
  router.post("/api/maintenance/restore", async ({ request }) => {
    const body = await request.json().catch(() => null) as { id?: unknown; revision?: unknown } | null;
    if (typeof body?.id !== "string" || !validRestoreId(body.id) ||
        (body.revision !== undefined && (typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision)))) {
      throw new ApiError(400, "Choose a session in Trash and preview it first.");
    }
    const result = await recoverTrash({ mode: "trash-recovery", home: qmHome(), id: body.id, revision: body.revision });
    if (!result || typeof result !== "object") throw new ApiError(503, "Refresh storage to check the result.");
    if ("problem" in result && result.problem) throw new ApiError(409, result.problem);
    return json(result);
  });
  // Settle a restore that stopped part way (#104). Refused unless every lock it left names a process that is gone.
  router.post("/api/maintenance/restore/recover", async () => {
    const result = await recoverTrash({ mode: "restore-recovery", home: qmHome() });
    if (!result || typeof result !== "object") throw new ApiError(503, "Refresh storage to check the result.");
    if ("problem" in result && result.problem) throw new ApiError(409, result.problem);
    return json(result);
  });
  router.get("/api/maintenance/worktrees", async () => {
    const report = await historyRead({ mode: "worktree-usage", home: qmHome() });
    if (!report) throw new ApiError(503, "Could not measure worktrees. Try again.");
    return json(report);
  });
  // Scan on demand only. Never count shared checkpoints as reclaimable space.
  router.get("/api/maintenance", async () => {
    const inventory = await storageInventory(qmHome());
    const folders = [...new Set(read().projects.flatMap(p => p.folders))].map(path => {
      const status = folderState(path);
      return { path, available: status === "Available", status };
    });
    // Shown at the top of Storage: a restore that stopped after clearing Trash may have no row left (#104).
    return json({ ...inventory, folders, worktrees: await worktreesListing(), interruptedRestore: journalPending(qmHome()) });
  });
}
