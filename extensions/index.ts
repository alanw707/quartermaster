/**
 * The built-in extensions, bundled into `qm.exe` (ticket 01). Each is written
 * against the same API as a developer's extension and listed in
 * `session_start.extensions` with `layer: "builtin"`.
 */
import type { ExtensionFactory } from "../src/extensions.ts";
import example from "./example/index.ts";
import mcp from "./mcp/index.ts";
import tasks from "./tasks/index.ts";
import retro from "./retro/index.ts";
import { existsSync } from "node:fs";
import { projectMcpPath, userMcpPath } from "../src/mcp/config.ts";

/**
 * A built-in extension. Its recorded hash is of its factory's text as it runs
 * (`factory.toString()`): the bundler cannot also embed a file's source as
 * text beside its code, so the hash names the code in this build.
 */
export type BuiltinExtension = {
  name: string;
  factory: ExtensionFactory;
  /** Whether a session in `cwd` loads it at all; always, without this. One not loaded is not listed in `session_start.extensions`. */
  wanted?: (cwd: string) => boolean;
};

export const BUILTIN_EXTENSIONS: readonly BuiltinExtension[] = [
  { name: "example", factory: example },
  // The retrospective (ticket 10): `/retro`, and a last turn when a session of `retro.minTurns` turns ends.
  { name: "retro", factory: retro },
  // The MCP bridge (ticket 08): loaded only where an mcp.json exists, and it starts nothing unless a session uses a server.
  { name: "mcp", factory: mcp, wanted: (cwd) => existsSync(userMcpPath()) || existsSync(projectMcpPath(cwd)) },
  // The task list (ticket 07): its `tasks` tool is in the built-in config's `tools.core`.
  { name: "tasks", factory: tasks },
];
