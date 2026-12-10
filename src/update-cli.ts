import { compareVersions, downloadable, installOf, latestVersion, npmRegistry, releaseNotes } from "./update.ts";

/**
 * `qm update` in the exe. For an npm install the launcher's `qm` (npm/quartermaster/bin/qm.js)
 * takes `qm update` itself, since npm cannot replace qm.exe while it runs: it asks this for
 * `qm update --json` and runs npm. Run here directly, it says where things stand.
 *
 *   qm update --json   { install, current, latest, available, canUpdate, prefix? }; exit 1 with the reason on
 *                      stderr when the registry cannot be asked
 */
export async function updateCommand(args: string[]): Promise<number> {
  const install = installOf();
  const json = args.includes("--json");
  if (install.kind !== "npm" && !json) {
    console.log(
      install.kind === "npx"
        ? "This copy runs through npx: `npx @alanw707/quartermaster@latest` always opens the newest version."
        : "This copy of Quartermaster was not installed with `npm install -g`, so it does not update itself.\n" +
            "Download the newest from https://github.com/alanw707/quartermaster/releases, or install with npm (docs/install.md).",
    );
    return 0;
  }
  let latest: string;
  const registry = npmRegistry({ prefix: install.prefix });
  try {
    latest = await latestVersion(registry);
  } catch (error) {
    console.error(`qm: could not ask the npm registry for the newest version: ${(error as Error).message}`);
    return 1;
  }
  const newer = compareVersions(latest, install.version) > 0;
  // A version just published is named before npm can serve its exes: not offered until it can.
  const available = newer && (await downloadable(registry, latest));
  if (newer && !available && !json) {
    console.log(`Quartermaster ${latest} is being published and cannot be installed whole yet (you have ${install.version}). Try again in a few minutes.`);
    return 0;
  }
  const canUpdate = install.kind === "npm" && !!install.prefix;
  if (json) {
    console.log(JSON.stringify({ install: install.kind, current: install.version, latest, available, canUpdate, ...(install.prefix ? { prefix: install.prefix } : {}) }));
    return 0;
  }
  console.log(
    available
      ? `Quartermaster ${latest} is out (you have ${install.version}): ${releaseNotes(latest)}\nClose the app, then run: npm install -g @alanw707/quartermaster@${latest}`
      : `Quartermaster ${install.version} is the newest.`,
  );
  return 0;
}
