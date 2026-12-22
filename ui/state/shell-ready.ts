import { post } from "../api.ts";

/** Asked again only this long after the last time: the core keeps a shell waiting for ten minutes. */
const AGAIN_MS = 60_000;
let asked = -Infinity;

/**
 * A message is being written: have the session's shell started meanwhile, as Windows can hold a start up for
 * seconds. Only ever a head start, so a refusal is not shown: the first command starts its own shell.
 */
export function shellReady(cwd: string | undefined): void {
  if (performance.now() - asked < AGAIN_MS) return;
  asked = performance.now();
  void post("/api/shell/ready", { cwd }).catch(() => {});
}
