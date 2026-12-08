import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { qmHome } from "./paths.ts";
import { COMPILED } from "./version.ts";

/**
 * Data files (price tables and the like) ship inside the executable and can be
 * overridden without a rebuild. Import the file as text so the bundler embeds it:
 *
 *   import bundled from "../data/prices.json" with { type: "text" };
 *   const { text, source } = loadData("prices.json", bundled);
 *
 * Looked up in order: the Quartermaster home folder, then (for the compiled
 * executable) the folder the executable is in, then the bundled copy.
 */
export function dataOverridePaths(name: string): string[] {
  const paths = [join(qmHome(), name)];
  if (COMPILED) paths.push(join(dirname(process.execPath), name));
  return paths;
}

export function loadData(name: string, bundled: string): { text: string; source: string } {
  for (const path of dataOverridePaths(name)) {
    if (existsSync(path)) return { text: readFileSync(path, "utf8"), source: path };
  }
  return { text: bundled, source: "bundled" };
}
