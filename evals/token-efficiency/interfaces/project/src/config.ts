import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The service's settings, from config.json: `timeout` in seconds. */
export type Config = { name: string; timeout: number; retries: number };

export function loadConfig(dir: string = join(import.meta.dir, "..")): Config {
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
  return { name: String(raw.name), timeout: Number(raw.timeout), retries: Number(raw.retries) };
}
