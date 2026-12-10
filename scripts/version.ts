/**
 * The release version lives in four files: package.json (qm --version),
 * app/src-tauri/tauri.conf.json (the installer's name and the app's version),
 * app/src-tauri/Cargo.toml and its entry in Cargo.lock.
 *
 *   bun run version            prints the version every file has, or fails naming the odd ones
 *   bun run version 0.2.0      writes 0.2.0 into all four
 *   bun run version --tag v0.2.0   fails unless the tag names the version all four have (CI, on a tag)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const tauri = join(root, "app", "src-tauri");

type Place = { file: string; read(text: string): string | undefined; write(text: string, version: string): string };

const jsonVersion: Pick<Place, "read" | "write"> = {
  read: (text) => JSON.parse(text).version,
  write: (text, version) => text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`),
};

const places: Place[] = [
  { file: join(root, "package.json"), ...jsonVersion },
  { file: join(tauri, "tauri.conf.json"), ...jsonVersion },
  {
    file: join(tauri, "Cargo.toml"),
    read: (text) => /^\[package\][\s\S]*?^version = "([^"]+)"/m.exec(text)?.[1],
    write: (text, version) => text.replace(/^(\[package\][\s\S]*?^version = )"[^"]+"/m, `$1"${version}"`),
  },
  {
    file: join(tauri, "Cargo.lock"),
    read: (text) => /^name = "quartermaster"\r?\nversion = "([^"]+)"/m.exec(text)?.[1],
    write: (text, version) => text.replace(/^(name = "quartermaster"\r?\nversion = )"[^"]+"/m, `$1"${version}"`),
  },
];

function versions(): Map<string, string | undefined> {
  return new Map(places.map((p) => [p.file, p.read(readFileSync(p.file, "utf8"))]));
}

/** The one version all four files agree on; exits naming each file when they do not. */
function agreed(): string {
  const found = versions();
  const distinct = new Set(found.values());
  const [only] = distinct;
  if (distinct.size === 1 && only) return only;
  console.error("The version files disagree:");
  for (const [file, version] of found) console.error(`  ${version ?? "(no version found)"}  ${file}`);
  process.exit(1);
}

/**
 * Whether a pushed tag may publish a release of `version`. Today: exactly `v<version>`.
 * TODO(human): decide what a tag may look like. Should `v0.2.0-rc.1` publish (as a
 * GitHub pre-release)? Should a tag without the `v` count?
 */
function tagMatches(tag: string, version: string): boolean {
  return tag === `v${version}`;
}

const [first, second] = process.argv.slice(2);

if (first === "--tag") {
  const tag = (second ?? "").replace(/^refs\/tags\//, "");
  const version = agreed();
  if (!tagMatches(tag, version)) {
    console.error(`Tag ${tag} does not name version ${version}. Run \`bun run version <version>\`, commit, and tag again.`);
    process.exit(1);
  }
  console.log(`Tag ${tag} names version ${version}.`);
} else if (first) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(first)) {
    console.error(`${first} is not a version like 0.2.0 or 0.2.0-rc.1.`);
    process.exit(1);
  }
  for (const p of places) writeFileSync(p.file, p.write(readFileSync(p.file, "utf8"), first));
  console.log(`Version ${agreed()} written to ${places.length} files.`);
} else {
  console.log(agreed());
}
