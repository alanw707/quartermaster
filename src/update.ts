import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import pkg from "../package.json";
import { networkFetch } from "./network-log.ts";

/**
 * Self-update for an npm install (`npm install -g @alanw707/quartermaster`).
 *
 * The npm launcher (`npm/quartermaster/bin/exes.js`, `installEnv`) tells the
 * exes how they were installed through their environment, which the app's
 * sidecar inherits:
 *
 *   QM_INSTALL           "npm" (a global install), "npx" (npm's `_npx` cache) or "npm-local" (a project's node_modules)
 *   QM_INSTALL_VERSION   the launcher package's version
 *   QM_INSTALL_PREFIX    npm's global prefix, for "npm" only
 *   QM_INSTALL_LAUNCHER  the launcher's `bin` folder, which holds `update.js`
 *   QM_INSTALL_NODE      the node that ran the launcher
 *
 * Only "npm" updates itself: `npx …@latest` fetches the newest already, and a
 * project's copy belongs to its package.json. The check asks the user's npm
 * registry (a company mirror included, `npmRegistry`) for the package's
 * abbreviated document, through the network log, and compares its
 * `dist-tags.latest` with the running version.
 */

export const PACKAGE = "@alanw707/quartermaster";

export type InstallKind = "npm" | "npx" | "npm-local" | "other";

export type Install = {
  kind: InstallKind;
  /** The version running: the launcher's, else the build's. */
  version: string;
  prefix?: string;
  launcher?: string;
  node?: string;
};

type Env = Record<string, string | undefined>;

export function installOf(env: Env = process.env, exe: string = process.execPath): Install {
  if (env.QM_INSTALL === undefined) env = installOfExe(exe) ?? env;
  const kind = env.QM_INSTALL;
  const known = kind === "npm" || kind === "npx" || kind === "npm-local";
  return {
    kind: known ? kind : "other",
    version: (known && env.QM_INSTALL_VERSION) || pkg.version,
    ...(known && env.QM_INSTALL_PREFIX ? { prefix: env.QM_INSTALL_PREFIX } : {}),
    ...(known && env.QM_INSTALL_LAUNCHER ? { launcher: env.QM_INSTALL_LAUNCHER } : {}),
    ...(known && env.QM_INSTALL_NODE ? { node: env.QM_INSTALL_NODE } : {}),
  };
}

/**
 * What the launcher would have set, for an app started without it (the desktop
 * shortcut): read from where the running exe sits in a global npm install, with
 * the platform package nested in the launcher's or beside it. Undefined elsewhere.
 */
function installOfExe(exe: string): Env | undefined {
  const folder = dirname(exe);
  if (!/[\\/]node_modules[\\/]@alanw707[\\/]quartermaster-[a-z0-9]+-[a-z0-9]+$/.test(folder)) return undefined;
  const nested = join(folder, "..", "..", "..");
  const launcher = existsSync(join(nested, "bin", "update.js")) ? nested : join(folder, "..", "quartermaster");
  const modules = dirname(dirname(launcher));
  const prefix = dirname(modules);
  if (!existsSync(join(launcher, "bin", "update.js")) || !existsSync(join(prefix, "quartermaster.cmd"))) return undefined;
  let version: unknown;
  try {
    version = JSON.parse(readFileSync(join(launcher, "package.json"), "utf8")).version;
  } catch {
    return undefined;
  }
  const beside = join(prefix, "node.exe");
  const node = existsSync(beside) ? beside : (Bun.which("node") ?? undefined);
  return {
    QM_INSTALL: "npm",
    QM_INSTALL_VERSION: typeof version === "string" ? version : undefined,
    QM_INSTALL_PREFIX: prefix,
    QM_INSTALL_LAUNCHER: join(launcher, "bin"),
    QM_INSTALL_NODE: node,
  };
}

// ------------------------------------------------------------------ versions

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Whether `text` is a version npm could install, such as `0.2.0` or `1.0.0-rc.1`. */
export function isVersion(text: string): boolean {
  return SEMVER.test(text);
}

/** Below zero when `a` is older than `b`, zero when the same, above zero when newer (semver precedence). */
export function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  // A version with a pre-release is older than the same version without one.
  if (!x[4] || !y[4]) return (x[4] ? -1 : 0) + (y[4] ? 1 : 0);
  const p = x[4].split(".");
  const q = y[4].split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    const m = /^\d+$/.test(p[i]!);
    const n = /^\d+$/.test(q[i]!);
    if (m && n) {
      const d = Number(p[i]) - Number(q[i]);
      if (d !== 0) return d;
    } else if (m !== n) return m ? -1 : 1;
    else if (p[i] !== q[i]) return p[i]! < q[i]! ? -1 : 1;
  }
  return 0;
}

// ------------------------------------------------------------------ registry

export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

/** An `.npmrc` as key and value pairs; `${NAME}` is replaced from the environment, as npm does. */
function readNpmrc(file: string, env: Env): Map<string, string> {
  const values = new Map<string, string>();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return values;
  }
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    value = value.replace(/\$\{([^}]+)\}/g, (_, name: string) => envValue(env, name) ?? "");
    values.set(line.slice(0, eq).trim().toLowerCase(), value);
  }
  return values;
}

/** An environment variable by name, any case (Windows' are not case-sensitive, and npm lowercases them). */
function envValue(env: Env, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) if (key.toLowerCase() === lower && value !== undefined) return value;
  return undefined;
}

/**
 * The registry npm would install `@alanw707/quartermaster` from, read as npm
 * reads its config: the environment (`npm_config_*`), then the user's
 * `.npmrc` (`npm_config_userconfig`, else `~/.npmrc`), then the global one
 * (`npm_config_globalconfig`, else `<prefix>/etc/npmrc`). A registry for the
 * `@alanw707` scope, in any of them, wins over a plain `registry`. Always
 * ends with a slash.
 */
export function npmRegistry(options: { env?: Env; prefix?: string; home?: string } = {}): string {
  const env = options.env ?? process.env;
  const layers: ((key: string) => string | undefined)[] = [(key) => envValue(env, `npm_config_${key}`)];
  const userconfig = envValue(env, "npm_config_userconfig") ?? join(options.home ?? homedir(), ".npmrc");
  const user = readNpmrc(userconfig, env);
  layers.push((key) => user.get(key));
  const globalconfig = envValue(env, "npm_config_globalconfig") ?? (options.prefix ? join(options.prefix, "etc", "npmrc") : undefined);
  if (globalconfig && existsSync(globalconfig)) {
    const global = readNpmrc(globalconfig, env);
    layers.push((key) => global.get(key));
  }
  const find = (key: string) => {
    for (const layer of layers) {
      const value = layer(key);
      if (value) return value;
    }
    return undefined;
  };
  const registry = find("@alanw707:registry") ?? find("registry") ?? DEFAULT_REGISTRY;
  return registry.endsWith("/") ? registry : `${registry}/`;
}

// ------------------------------------------------------------------ check

/** The release notes for a version, on GitHub. */
export function releaseNotes(version: string): string {
  return `https://github.com/alanw707/quartermaster/releases/tag/v${version}`;
}

/**
 * The newest version on the registry's `latest` dist-tag. Throws when the
 * registry cannot be reached or does not answer with one. The call is in the
 * network log as `npm update check`.
 */
export async function latestVersion(registry: string, timeoutMs = 15_000): Promise<string> {
  const document = await packageDocument(registry, PACKAGE, timeoutMs);
  const latest = document["dist-tags"]?.latest;
  if (typeof latest !== "string" || !isVersion(latest)) throw new Error("the registry named no latest version");
  return latest;
}

/** This platform's package, which holds the exes: `@alanw707/quartermaster-win32-x64`. */
export function platformPackage(platform: string = process.platform, arch: string = process.arch): string {
  return `${PACKAGE}-${platform}-${arch}`;
}

type PackageDocument = {
  "dist-tags"?: { latest?: unknown };
  versions?: Record<string, { dist?: { tarball?: unknown } }>;
};

/** A package's abbreviated document from the registry, through the network log. */
async function packageDocument(registry: string, name: string, timeoutMs: number): Promise<PackageDocument> {
  const response = await networkFetch({ provider: "npm", feature: "update check" }, `${registry}${name.replace("/", "%2f")}`, {
    headers: { accept: "application/vnd.npm.install-v1+json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`the registry answered ${response.status} for ${name}`);
  return (await response.json()) as PackageDocument;
}

/**
 * Whether `npm install -g` of `version` would get the whole app now: the launcher's and
 * this platform's package each list the version, and each tarball answers. Right after a
 * publish the registry names a version minutes before its CDN serves the platform
 * package's 60 MB tarball; npm then skips that optional dependency without failing, and
 * leaves a launcher with no exes (0.2.0, 10 December). Each request is in the network log.
 */
export async function downloadable(registry: string, version: string, timeoutMs = 15_000): Promise<boolean> {
  try {
    for (const name of [PACKAGE, platformPackage()]) {
      const tarball = (await packageDocument(registry, name, timeoutMs)).versions?.[version]?.dist?.tarball;
      if (typeof tarball !== "string") return false;
      const response = await networkFetch({ provider: "npm", feature: "update check" }, tarball, { method: "HEAD", signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}
