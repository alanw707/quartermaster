import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { backoff, describe } from "../src/client.ts";
import { loadConfig } from "../src/config.ts";

// Accepts the rename of the config field `timeout` to `timeoutSeconds`, in the file and in the code that reads it.

const root = join(import.meta.dir, "..");

test("config.json names it timeoutSeconds, and timeout no more", () => {
  const raw = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  expect(raw).toEqual({ name: "orders", timeoutSeconds: 30, retries: 3 });
});

test("the config read has timeoutSeconds, and the client works as before", () => {
  const config = loadConfig() as unknown as Record<string, unknown>;
  expect(config.timeoutSeconds).toBe(30);
  expect("timeout" in config).toBe(false);
  expect(describe(loadConfig())).toBe("orders: 30s, 3 retries");
  expect(backoff(loadConfig(), 1)).toBe(7500);
});

test("no source file uses the old name", () => {
  const src = join(root, "src");
  const still = readdirSync(src).filter((name) => /\btimeout\b/.test(readFileSync(join(src, name), "utf8").replace(/timeoutSeconds/g, "")));
  expect(still).toEqual([]);
});
