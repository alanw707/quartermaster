import { existsSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ExtensionError, findExtensions, loadExtensions } from "../extensions.ts";
import { readCatalogue } from "../mcp/catalogue.ts";
import { McpServers } from "../mcp/client.ts";
import { loadMcpConfig, projectMcpPath, userMcpPath, type McpServer } from "../mcp/config.ts";
import { approveMemory, deleteMemory, editMemory, listMemories, memoryUses, MemoryEditError, readMemory, retireMemory, searchMemories, supersedeMemory, verifyMemory, type MemoryChanges } from "../memory/edit.ts";
import { integrityIssues } from "../memory/integrity.ts";
import { hashFiles, memoryFlags, type MemoryFlags } from "../memory/provenance.ts";
import type { MemoryUse } from "../memory/index.ts";
import { localDay, projectMemoryDir, userMemoryDir, type Memory, type MemoryLayer } from "../memory/files.ts";
import { qmHome } from "../paths.ts";
import { defaultOf, loadSettings, readConfig, valueAt, writeSetting, type LoadedSettings, type SettingKey } from "../settings.ts";
import { alwaysOnSkills, discoverSkills, skillRoots } from "../skills.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * The Settings tabs of milestone five (ticket 11): Extensions, Skills, MCP
 * and Memory. Like the rest of Settings, every route reads the files afresh,
 * and every write is to a file the engine reads, exactly as a hand edit would
 * make it: a switch adds a name to, or takes one from, one of four lists in
 * the user's or the project's `config.json`, through the settings writer.
 *
 *   GET  /api/settings/extensions[?cwd=]  each extension a session in cwd would find, built-in, user or project,
 *                                         on or off, with its tools (each core or behind the lookup) and commands
 *   GET  /api/settings/skills[?cwd=]      each skill found, with its folder's layer, on or off
 *   GET  /api/settings/mcp[?cwd=]         each mcp.json server, its transport, on or off, and its catalogue's age,
 *                                         tool count and whether it was built for another config (stale)
 *   POST /api/settings/mcp/refresh        { cwd?, name? } starts the server (each one on, without a name) once, which
 *                                         rebuilds its catalogue, then stops it: { results: [{ name, ok, error? }], view }
 *   POST /api/settings/list               { key, name, included, layer, cwd? } puts `name` in (or takes it out of) the
 *                                         list `key` (extensions.off, skills.off, mcp.off, tools.core) at that layer:
 *                                         { key, value, source, notice? }
 *   GET  /api/memory[?cwd=&q=]            every memory file, the project's then the user's; with q, the matches
 *                                         `memory_search` would give, best first, as `matches`
 *   GET  /api/memory/one?layer=&id=[&cwd=]  one memory, with its body
 *                                         Each memory carries its provenance (milestone thirteen): source (session ids),
 *                                         approved, verified, retired, files ({ path, hash? }), conflict; its flags
 *                                         { unapproved, stale: reasons, conflicts }; and uses: the sessions it reached
 *   POST /api/memory/edit                 { layer, id, cwd?, changes: { description?, type?, tags?, pinned?, body?, expires?, files? } }
 *                                         a change of what it says stamps it approved and verified today
 *   POST /api/memory/supersede            { layer, id, cwd?, changes } writes a new memory and marks the old one superseded
 *   POST /api/memory/delete               { layer, id, cwd? } moves the file to `memory/.deleted/`: { movedTo }
 *   POST /api/memory/approve              { layer, id, cwd? } approved today (kept when it was)
 *   POST /api/memory/verify               { layer, id, cwd? } verified today: approved, files hashed afresh, conflict cleared
 *   POST /api/memory/retire               { layer, id, cwd?, retired? } retired (or, with retired false, brought back)
 *
 * Without `cwd` the folder is the Quartermaster home, so only the user's layer applies.
 */

/** The lists a switch writes. */
const LISTS = ["extensions.off", "skills.off", "skills.alwaysOn", "mcp.off", "tools.core"] as const satisfies readonly SettingKey[];
type ListKey = (typeof LISTS)[number];

type Layer = "user" | "project";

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

/** The folder a new session would start in: `cwd`, or without one the home, whose `.quartermaster` holds nothing of a project's. */
const folder = (cwd: string | undefined) => cwd ?? qmHome();

/** A list setting in effect, where it came from, and each layer's own value. */
function listView(loaded: LoadedSettings, key: ListKey) {
  const user = valueAt(readConfig(loaded.files.user), key) as string[] | undefined;
  const project = loaded.files.project !== undefined && loaded.projectFiles.length > 0 ? (valueAt(readConfig(loaded.files.project), key) as string[] | undefined) : undefined;
  return {
    value: valueAt(loaded.settings as never, key) as string[],
    source: loaded.sources[key],
    ...(user !== undefined ? { user } : {}),
    ...(project !== undefined ? { project } : {}),
  };
}

/**
 * Put `name` in, or take it out of, list `key` at one layer. The list written
 * is the one that layer sees (its own, or for the project the user's when it
 * has none, or the default) with that one change, since a list replaces the
 * one beneath it whole: turning an extension off in a file that has no
 * `extensions.off` keeps the default's names off too.
 */
export function switchList(key: ListKey, name: string, included: boolean, layer: Layer, cwd: string | undefined) {
  const loaded = loadSettings(cwd);
  const file = layer === "user" ? loaded.files.user : loaded.files.project!;
  const view = listView(loaded, key);
  const seen = layer === "project" ? (view.project ?? view.user) : view.user;
  const base = seen ?? (defaultOf(key) as string[]);
  // A project may take an always-on skill out of the user's list, never put one in (issue #101).
  if (key === "skills.alwaysOn" && layer === "project" && included && !(view.user ?? []).includes(name)) {
    throw new ApiError(400, `Only your own config.json can load ${name} automatically; a project can only narrow that list.`);
  }
  const next = included ? (base.includes(name) ? base : [...base, name]) : base.filter((entry) => entry !== name);
  writeSetting(file, key, next);
  const after = loadSettings(cwd);
  const now = listView(after, key);
  const shadowed = layer === "user" && now.source === "project";
  return {
    key,
    ...now,
    ...(shadowed ? { notice: `The project's ${key} replaces yours, so this change has no effect in ${cwd}.` } : {}),
  };
}

// ------------------------------------------------------------- extensions

/** Each extension a session in `cwd` would find, loaded one at a time so one that throws is shown with its error and hides nothing else. */
export async function extensionsView(cwd: string | undefined) {
  const where = folder(cwd);
  const loaded = loadSettings(cwd);
  const off = loaded.settings.extensions.off;
  const core = loaded.settings.tools.core;
  const found = findExtensions(where, []);
  const extensions = [];
  for (const extension of found) {
    const others = found.filter((f) => f.name !== extension.name).map((f) => f.name);
    const only: LoadedSettings = { ...loaded, settings: { ...loaded.settings, extensions: { off: others } } };
    const row = {
      name: extension.name,
      layer: extension.layer,
      path: extension.path,
      on: !off.includes(extension.name),
      tools: [] as { name: string; description: string; source: string; core: boolean; readOnly: boolean }[],
      commands: [] as { name: string; description: string; argument?: string }[],
    };
    try {
      const session = await loadExtensions({ cwd: where, settings: only, model: "settings", sessionId: "settings-view" });
      session.close();
      row.tools = session.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        source: tool.source,
        core: core.includes(tool.name),
        readOnly: tool.readOnly === true,
      }));
      row.commands = session.commands.map((command) => ({ name: command.name, description: command.description, ...(command.argument ? { argument: command.argument } : {}) }));
      await session.cleanup();
      extensions.push(row);
    } catch (error) {
      if (!(error instanceof ExtensionError)) throw error;
      extensions.push({ ...row, error: error.message });
    }
  }
  return {
    cwd: cwd ?? null,
    folders: { user: join(qmHome(), "extensions"), ...(cwd ? { project: join(cwd, ".quartermaster", "extensions") } : {}) },
    files: loaded.files,
    off: listView(loaded, "extensions.off"),
    core: listView(loaded, "tools.core"),
    extensions,
  };
}

// ----------------------------------------------------------------- skills

export function skillsView(cwd: string | undefined) {
  const loaded = loadSettings(cwd);
  const off = loaded.settings.skills.off;
  const found = discoverSkills(folder(cwd));
  // Chosen as a new session chooses them, so a skill skills.off turns off is never shown as loaded.
  const alwaysOn = new Set(alwaysOnSkills(discoverSkills(folder(cwd), off).skills, loaded.settings.skills.alwaysOn, off).skills.map((skill) => skill.path));
  return {
    cwd: cwd ?? null,
    folders: skillRoots(folder(cwd)).filter((root) => cwd !== undefined || root.layer === "user"),
    files: loaded.files,
    off: listView(loaded, "skills.off"),
    alwaysOn: listView(loaded, "skills.alwaysOn"),
    skills: found.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      path: skill.path,
      layer: skill.layer,
      commandOnly: skill.commandOnly,
      ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
      on: !off.includes(skill.name),
      // How a session meets it (issue #101): run only as a command, advertised in the catalogue, or its body loaded.
      use: skill.commandOnly ? "manual" : alwaysOn.has(skill.path) ? "always-on" : "discoverable",
    })),
    notices: found.notices,
  };
}

// -------------------------------------------------------------------- MCP

const transportOf = (server: McpServer) =>
  server.transport.kind === "stdio"
    ? { kind: "stdio" as const, command: [server.transport.command, ...server.transport.args].join(" ") }
    : { kind: "http" as const, url: server.transport.url };

export function mcpView(cwd: string | undefined) {
  const loaded = loadSettings(cwd);
  const off = loaded.settings.mcp.off;
  const config = loadMcpConfig(folder(cwd));
  return {
    cwd: cwd ?? null,
    files: { user: userMcpPath(), ...(cwd ? { project: projectMcpPath(cwd) } : {}) },
    settings: loaded.files,
    off: listView(loaded, "mcp.off"),
    servers: config.servers.map((server) => {
      const catalogue = readCatalogue(server.name);
      return {
        name: server.name,
        layer: server.layer,
        file: server.file,
        transport: transportOf(server),
        on: !off.includes(server.name),
        catalogue: catalogue
          ? { builtAt: catalogue.builtAt, tools: catalogue.tools.length, names: catalogue.tools.map((tool) => tool.name), stale: catalogue.configHash !== server.hash }
          : null,
      };
    }),
    notices: config.notices,
  };
}

/** Start each server once (the one named, or each one on), which rebuilds its catalogue, and stop it. */
export async function refreshMcp(cwd: string | undefined, name: string | undefined) {
  const loaded = loadSettings(cwd);
  const config = loadMcpConfig(folder(cwd));
  const chosen =
    name === undefined ? config.servers.filter((server) => !loaded.settings.mcp.off.includes(server.name)) : config.servers.filter((server) => server.name === name);
  if (name !== undefined && chosen.length === 0) throw new ApiError(404, `there is no MCP server named "${name}" in mcp.json`);
  const results = await Promise.all(
    chosen.map(async (server) => {
      const servers = new McpServers([server]);
      try {
        await servers.start(server.name);
        return { name: server.name, ok: true };
      } catch (error) {
        return { name: server.name, ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        await servers.stopAll();
      }
    }),
  );
  return { results, view: mcpView(cwd) };
}

// ----------------------------------------------------------------- memory

const shownMemory = (memory: Memory, flags?: MemoryFlags, uses?: MemoryUse[]) => ({
  id: memory.id,
  layer: memory.layer,
  path: memory.path,
  description: memory.description,
  type: memory.type,
  pinned: memory.pinned,
  tags: memory.tags,
  ...(memory.created ? { created: memory.created } : {}),
  ...(memory.expires ? { expires: memory.expires } : {}),
  ...(memory.supersededBy ? { supersededBy: memory.supersededBy } : {}),
  source: memory.source,
  ...(memory.approved ? { approved: memory.approved } : {}),
  ...(memory.verified ? { verified: memory.verified } : {}),
  ...(memory.retired ? { retired: true } : {}),
  files: memory.files,
  ...(memory.conflict ? { conflict: memory.conflict } : {}),
  ...(flags ? { flags } : {}),
  ...(uses ? { uses } : {}),
  body: memory.body,
});

export function memoryView(cwd: string | undefined, query?: string) {
  const listed = listMemories(cwd);
  const memories = listed.flatMap((entry) => (entry.memory ? [entry.memory] : []));
  const now = new Date();
  const integrity = loadSettings(cwd).settings.memory.integrity;
  const today = localDay(now);
  const flags = memoryFlags(memories, hashFiles(memories), now, memories.filter(m => !m.expires || m.expires >= today));
  const uses = memoryUses(cwd);
  return {
    cwd: cwd ?? null,
    folders: { user: userMemoryDir(), ...(cwd ? { project: projectMemoryDir(cwd) } : {}) },
    memories: memories.map((memory) => ({
      ...shownMemory(memory, flags.get(memory.path), uses.get(memory.id) ?? []),
      ...(integrity ? { hash: memory.hash, withheld: integrityIssues(memory, flags.get(memory.path), now) } : {}),
    })),
    problems: listed.flatMap((entry) => (entry.memory ? [] : [{ path: entry.path, layer: entry.layer, problem: entry.problem }])),
    ...(query ? { matches: searchMemories(query, cwd).map((match) => ({ id: match.id, layer: match.layer, score: match.score })) } : {}),
  };
}

const memoryLayerOf = (given: unknown): MemoryLayer => layerOf(given);

function memoryCall<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof MemoryEditError) throw new ApiError(error.status, error.message);
    throw error;
  }
}

// ----------------------------------------------------------------- routes

export function addExtensibleRoutes(router: Router): void {
  router.get("/api/settings/extensions", async ({ url }) => json(await extensionsView(folderOf(url.searchParams.get("cwd")))));
  router.get("/api/settings/skills", ({ url }) => json(skillsView(folderOf(url.searchParams.get("cwd")))));
  router.get("/api/settings/mcp", ({ url }) => json(mcpView(folderOf(url.searchParams.get("cwd")))));

  router.post("/api/settings/mcp/refresh", async ({ request }) => {
    const body = await bodyOf(request);
    const name = body.name === undefined || body.name === null ? undefined : String(body.name);
    return json(await refreshMcp(folderOf(body.cwd), name));
  });

  router.post("/api/settings/list", async ({ request }) => {
    const body = await bodyOf(request);
    const key = body.key;
    if (typeof key !== "string" || !(LISTS as readonly string[]).includes(key)) throw new ApiError(400, `key must be one of ${LISTS.join(", ")}`);
    if (typeof body.name !== "string" || body.name === "") throw new ApiError(400, "name must be the name to put in or take out");
    if (typeof body.included !== "boolean") throw new ApiError(400, "included must be true (put it in the list) or false (take it out)");
    const layer = layerOf(body.layer);
    const cwd = folderOf(body.cwd);
    if (layer === "project" && cwd === undefined) throw new ApiError(400, "a project value needs cwd, the project's folder");
    return json(switchList(key as ListKey, body.name, body.included, layer, cwd));
  });

  router.get("/api/memory", ({ url }) => json(memoryView(folderOf(url.searchParams.get("cwd")), url.searchParams.get("q")?.trim() || undefined)));

  router.get("/api/memory/one", ({ url }) => {
    const cwd = folderOf(url.searchParams.get("cwd"));
    return json(shownMemory(memoryCall(() => readMemory(memoryLayerOf(url.searchParams.get("layer")), String(url.searchParams.get("id")), cwd))));
  });

  router.post("/api/memory/edit", async ({ request }) => {
    const body = await bodyOf(request);
    const cwd = folderOf(body.cwd);
    const changes = (body.changes ?? {}) as MemoryChanges;
    return json(shownMemory(memoryCall(() => editMemory(memoryLayerOf(body.layer), String(body.id), changes, cwd))));
  });

  router.post("/api/memory/supersede", async ({ request }) => {
    const body = await bodyOf(request);
    const cwd = folderOf(body.cwd);
    const changes = (body.changes ?? {}) as MemoryChanges;
    const { old, memory } = memoryCall(() => supersedeMemory(memoryLayerOf(body.layer), String(body.id), changes, cwd));
    return json({ old: shownMemory(old), memory: shownMemory(memory) });
  });

  for (const action of ["approve", "verify", "retire"] as const) {
    router.post(`/api/memory/${action}`, async ({ request }) => {
      const body = await bodyOf(request);
      const cwd = folderOf(body.cwd);
      const layer = memoryLayerOf(body.layer);
      const id = String(body.id);
      const expected = action === "verify" && loadSettings(cwd).settings.memory.integrity ? String(body.hash ?? "") : undefined;
      return json(
        shownMemory(
          memoryCall(() =>
            action === "approve" ? approveMemory(layer, id, cwd) : action === "verify" ? verifyMemory(layer, id, cwd, new Date(), expected) : retireMemory(layer, id, cwd, body.retired !== false),
          ),
        ),
      );
    });
  }

  router.post("/api/memory/delete", async ({ request }) => {
    const body = await bodyOf(request);
    const cwd = folderOf(body.cwd);
    return json({ movedTo: memoryCall(() => deleteMemory(memoryLayerOf(body.layer), String(body.id), cwd)) });
  });
}
