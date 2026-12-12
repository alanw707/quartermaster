import type { Config } from "./config.ts";

/** One line saying how the client will call the service. */
export function describe(config: Config): string {
  return `${config.name}: ${config.timeout}s, ${config.retries} retries`;
}

/** How long to wait before the given attempt, in milliseconds: the timeout shared out over the retries. */
export function backoff(config: Config, attempt: number): number {
  return Math.round((config.timeout * 1000 * attempt) / (config.retries + 1));
}
