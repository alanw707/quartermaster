import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import { ApiError, json, type Router } from "./router.ts";

/** Personal display preferences, independent of the webview port and session records. */
export type SidebarPreferences = { archiveDays?: number; pins: string[]; sessions: Record<string, string>; folders: Record<string, string> };
const path = () => join(qmHome(), "sidebar.json");
function read(): SidebarPreferences {
  if (!existsSync(path())) return { pins: [], sessions: {}, folders: {} };
  return JSON.parse(readFileSync(path(), "utf8"));
}

export function addSidebarRoutes(router: Router) {
  router.get("/api/sidebar", () => json(read()));
  router.post("/api/sidebar", async ({ request }) => {
    const { kind, key, value } = await request.json() as { kind: string; key: string; value: unknown };
    if (typeof key !== "string" || !key || key.length > 32768 || key in Object.prototype) throw new ApiError(400, "Invalid sidebar item.");
    const prefs = read();
    if (kind === "archiveDays" && typeof value === "number" && [0,30,90,180].includes(value)) {
      prefs.archiveDays = value;
    } else if (kind === "pin" && typeof value === "boolean") {
      prefs.pins = prefs.pins.filter(id => id !== key);
      if (value) prefs.pins.unshift(key);
    } else if ((kind === "session" || kind === "folder") && typeof value === "string" && value.length <= 120 && !/[\r\n]/.test(value)) {
      const labels = kind === "session" ? prefs.sessions : prefs.folders;
      if (value.trim()) labels[key] = value.trim();
      else delete labels[key];
    } else throw new ApiError(400, "Invalid sidebar preference.");
    mkdirSync(qmHome(), { recursive: true });
    const temp = `${path()}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(prefs));
    renameSync(temp, path());
    return json(prefs);
  });
}
