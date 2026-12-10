import { createHash } from "node:crypto";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import { ConfigError, PROJECT_FOLDER, readConfig } from "../settings.ts";

/**
 * The MCP config (milestone five, ticket 08): `<home>/mcp.json` and
 * `<project>/.quartermaster/mcp.json`, in the common format
 *
 *   { "mcpServers": { "<name>": { "command", "args"?, "env"? } | { "url", "headers"? } } }
 *
 * A project entry replaces the user's of the same name, whole. A key
 * Quartermaster does not read is kept in the entry (and so in its hash) and
 * reported; an entry it cannot use is left out and reported. A file that is
 * not a JSON object stops the start, naming the file, as a config file does.
 */

export type McpTransport =
  | { kind: "stdio"; command: string; args: string[]; env: Record<string, string> }
  | { kind: "http"; url: string; headers: Record<string, string> };

/** One configured server. */
export type McpServer = {
  name: string;
  /** Which file it came from. */
  layer: "user" | "project";
  file: string;
  /** The entry as written, unknown keys included. */
  entry: Record<string, unknown>;
  transport: McpTransport;
  /** `sha256:<hex>` of the entry, its keys sorted: a catalogue built for another config is stale. */
  hash: string;
};

export type McpConfig = {
  /** In order: the user's, then the project's that replace none of them. */
  servers: McpServer[];
  /** Lines about keys kept but not read, and entries left out. */
  notices: string[];
  /** Whether the project has an `mcp.json`: it is then a project file of the session. */
  projectFile: boolean;
};

export function userMcpPath(): string {
  return join(qmHome(), "mcp.json");
}

export function projectMcpPath(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "mcp.json");
}

/** A server's name must be usable in a tool name (`mcp__<name>__<tool>`) and as a file name. */
const SERVER_NAME = /^[A-Za-z0-9_-]{1,40}$/;
const KNOWN_KEYS = new Set(["command", "args", "env", "url", "headers", "type"]);

/** JSON with every object's keys sorted, so the same entry always hashes the same. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function configHash(entry: Record<string, unknown>): string {
  return `sha256:${createHash("sha256").update(stableJson(entry)).digest("hex")}`;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): Record<string, string> =>
  isObject(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "string")) as Record<string, string> : {};

function readFile(file: string, layer: McpServer["layer"], notices: string[]): McpServer[] | undefined {
  const json = readConfig(file);
  if (!json) return undefined;
  for (const key of Object.keys(json)) if (key !== "mcpServers") notices.push(`${file}: the key "${key}" is not one Quartermaster reads; it is kept.`);
  const listed = json.mcpServers ?? {};
  if (!isObject(listed)) throw new ConfigError(file, 'has an "mcpServers" that is not an object of servers by name');
  const servers: McpServer[] = [];
  for (const [name, entry] of Object.entries(listed)) {
    if (!SERVER_NAME.test(name)) {
      notices.push(`${file}: the MCP server "${name}" is left out: a server's name is letters, digits, "_" and "-", at most 40.`);
      continue;
    }
    if (!isObject(entry)) {
      notices.push(`${file}: the MCP server "${name}" is not an object, so it is left out.`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!KNOWN_KEYS.has(key)) notices.push(`${file}: the MCP server "${name}" has the key "${key}", which Quartermaster does not read; it is kept.`);
    }
    let transport: McpTransport;
    if (typeof entry.command === "string" && entry.command) {
      const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === "string") : [];
      transport = { kind: "stdio", command: entry.command, args, env: strings(entry.env) };
    } else if (typeof entry.url === "string" && entry.url) {
      transport = { kind: "http", url: entry.url, headers: strings(entry.headers) };
    } else {
      notices.push(`${file}: the MCP server "${name}" has neither "command" nor "url", so it is left out.`);
      continue;
    }
    servers.push({ name, layer, file, entry, transport, hash: configHash(entry) });
  }
  return servers;
}

/** The servers a session in `cwd` may use. Read afresh on each call. */
export function loadMcpConfig(cwd: string): McpConfig {
  const notices: string[] = [];
  const user = readFile(userMcpPath(), "user", notices) ?? [];
  const project = readFile(projectMcpPath(cwd), "project", notices);
  const byName = new Map(user.map((server) => [server.name, server]));
  for (const server of project ?? []) byName.set(server.name, server);
  return { servers: [...byName.values()], notices, projectFile: project !== undefined };
}
