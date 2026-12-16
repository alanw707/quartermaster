import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { qmHome } from "../paths.ts";
import { recordPaths } from "../sessions.ts";
import { samePath } from "../workspace.ts";
import { worktreesListing } from "../worktrees-cli.ts";
import { ApiError, json, type Router } from "./router.ts";

type Story = { id: string; text: string; source: string; done: boolean; sessions: string[] };
type Project = { id: string; name: string; folders: string[]; stories: Story[] };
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
function save(data: Projects) {
  data.revision++;
  mkdirSync(qmHome(), { recursive: true });
  const tmp = store() + `.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, store());
  return json(data);
}

/** Explicit links only. A story is never dispatched automatically or fetched from its source. */
export function addProjectRoutes(router: Router) {
  router.get("/api/projects", () => json(read()));
  router.post("/api/projects", async ({request}) => {
    const input = await request.json() as Record<string, unknown>;
    if (!input || typeof input !== "object") throw new ApiError(400, "Expected a project change.");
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
      switch (input.action) {
        case "workspace": {
          // The random project id is generated locally, never derived from a pasted name.
          if (!/^[0-9a-f-]{36}$/.test(p.id)) throw new ApiError(400, "Invalid project id.");
          const path = join(data.home, p.id);
          if (existsSync(path)) throw new ApiError(409, "Workspace already exists. Link it instead.");
          mkdirSync(path, {recursive: true});
          p.folders.push(path);
          break;
        }
        case "link": {
          const path = folder(input.path);
          if (p.folders.some(f => samePath(f, path))) throw new ApiError(409, "Already linked.");
          if (input.previous !== undefined) {
            const index = p.folders.indexOf(field(input.previous, 32768));
            if (index === -1) throw new ApiError(409, "Folder no longer linked.");
            p.folders[index] = path;
          } else p.folders.push(path);
          break;
        }
        case "unlink": p.folders = p.folders.filter(f => f !== input.path); break;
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
  });
  // Only scan on demand. JSONL bytes do not include checkpoints or output blobs.
  router.get("/api/maintenance", async () => {
    const records = recordPaths();
    let bytes = 0, unknown = 0;
    for (const path of records) {
      try { bytes += statSync(path).size; } catch { unknown++; }
    }
    const folders = [...new Set(read().projects.flatMap(p => p.folders))].map(path => {
      try { return {path, available: statSync(path).isDirectory()}; } catch { return {path, available: false}; }
    });
    return json({ bytes, unknown, folders, records: records.length, worktrees: await worktreesListing() });
  });
}
