import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "../paths.ts";

/**
 * The MCP catalogue cache (ADR-0014): what each server offered when it last
 * started, so `tool_search` is answered without starting it. One file per
 * server, `<home>/mcp-catalogue/<server>.json`, holding the config hash it
 * was built for: a catalogue whose hash is not the server's config's now is
 * stale, and treated as missing.
 */

/** A tool as the catalogue keeps it: what `tools/list` said of it. */
export type CatalogueTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; [key: string]: unknown };
};

export type Catalogue = {
  server: string;
  /** The server's config hash when it was built (`config.ts` `configHash`). */
  configHash: string;
  /** When it was built, ISO 8601. */
  builtAt: string;
  tools: CatalogueTool[];
};

export function catalogueDir(): string {
  return join(qmHome(), "mcp-catalogue");
}

export function cataloguePath(server: string): string {
  return join(catalogueDir(), `${server}.json`);
}

/** A server's catalogue; undefined when there is none, or it cannot be read as one. */
export function readCatalogue(server: string): Catalogue | undefined {
  try {
    const json = JSON.parse(readFileSync(cataloguePath(server), "utf8")) as Catalogue;
    if (json?.server !== server || typeof json.configHash !== "string" || !Array.isArray(json.tools)) return undefined;
    return json;
  } catch {
    return undefined;
  }
}

/** Write a catalogue whole: to a temporary file first, so a session reading it never sees half of one. */
export function writeCatalogue(catalogue: Catalogue): void {
  mkdirSync(catalogueDir(), { recursive: true });
  const file = cataloguePath(catalogue.server);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(catalogue, null, 2) + "\n");
  renameSync(temporary, file);
}
