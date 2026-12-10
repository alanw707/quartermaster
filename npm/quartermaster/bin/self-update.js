// `qm update [--check]` for an npm install: asks qm.exe (`qm update --json`) whether a
// newer version is out, refuses while the app or another qm runs from this install
// (Windows will not replace a running exe), then runs npm in this terminal.
"use strict";
const { spawn, spawnSync } = require("node:child_process");
const path = require("node:path");
const { exeFolder, installEnv } = require("./exes.js");
const { npmCommand, installArgs, quote } = require("./npm.js");

/** The Quartermaster exes running from `folder`, by name and pid. */
function runningExes(folder) {
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='quartermaster.exe' or Name='qm.exe'\" | " +
    "ForEach-Object { \"$($_.ProcessId)`t$($_.ExecutablePath)\" }";
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true });
  if (out.status !== 0) return [];
  const prefix = path.resolve(folder).toLowerCase() + path.sep;
  return out.stdout
    .split(/\r?\n/)
    .map((line) => line.split("\t"))
    .filter(([, exe]) => exe && exe.toLowerCase().startsWith(prefix))
    .map(([pid, exe]) => ({ pid: Number(pid), name: path.basename(exe) }));
}

async function qmUpdate(args) {
  const folder = exeFolder();
  const env = { ...process.env, ...installEnv() };
  const asked = spawnSync(path.join(folder, "qm.exe"), ["update", "--json"], { env, encoding: "utf8", windowsHide: true });
  if (asked.status !== 0) {
    process.stderr.write(asked.stderr || `qm update: qm.exe exited with code ${asked.status}\n`);
    return 1;
  }
  const state = JSON.parse(asked.stdout);
  if (!state.available) {
    console.log(`Quartermaster ${state.current} is the newest.`);
    return 0;
  }
  const notes = `https://github.com/alanw707/quartermaster/releases/tag/v${state.latest}`;
  if (args.includes("--check")) {
    console.log(`Quartermaster ${state.latest} is out (you have ${state.current}): ${notes}\nRun \`qm update\` to install it.`);
    return 0;
  }
  if (!state.canUpdate) {
    console.log(
      env.QM_INSTALL === "npx"
        ? `Quartermaster ${state.latest} is out. npx runs it with: npx @alanw707/quartermaster@latest`
        : `Quartermaster ${state.latest} is out. This copy is a project's; update it there: npm install @alanw707/quartermaster@${state.latest}`,
    );
    return 1;
  }
  const running = runningExes(folder);
  if (running.length > 0) {
    console.error(
      `Close Quartermaster first: ${running.map((p) => `${p.name} (pid ${p.pid})`).join(", ")} ` +
        "still running from this install, and Windows will not replace a running exe.\n" +
        "Or use Restart to update in the app, which waits for running sessions.",
    );
    return 1;
  }
  console.log(`Updating Quartermaster ${state.current} to ${state.latest} (${notes})`);
  const npm = npmCommand();
  const npmArgs = [...npm.args, ...installArgs(state.prefix, state.latest)];
  return new Promise((resolve) => {
    const child = spawn(npm.command, npm.shell ? npmArgs.map(quote) : npmArgs, { stdio: "inherit", shell: npm.shell });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", (error) => {
      console.error(`npm did not start: ${error.message}`);
      resolve(1);
    });
  });
}

module.exports = { qmUpdate, runningExes };
