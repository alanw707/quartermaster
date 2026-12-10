#!/usr/bin/env node
// The self-update helper. The app's core (src/serve/update-api.ts) starts it
// detached, then has the app quit:
//
//   node update.js --version X.Y.Z --prefix <npm global prefix> --launcher <this bin>
//                  --wait <pid>,<pid> --result <update.json> --log <update.log>
//
// Windows will not replace a running exe, so it waits for the core and the app
// to exit, runs `npm install -g --prefix <prefix> @alanw707/quartermaster@X.Y.Z`
// with npm's output in the log, writes { version, ok, message?, at } to the
// result file (the next launch shows a failure), and reopens the app: the new
// version, or the old one when npm failed.
"use strict";
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { npmCommand, installArgs, quote } = require("./npm.js");

/** How long to wait for the app to close before giving up. */
const WAIT_MS = 2 * 60 * 1000;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function options(argv) {
  const named = {};
  for (let i = 0; i < argv.length; i += 2) named[argv[i].replace(/^--/, "")] = argv[i + 1] ?? "";
  return named;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function exited(pids) {
  const deadline = Date.now() + WAIT_MS;
  while (pids.some(alive)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  // A moment more, for Windows to let go of the exe files.
  await new Promise((resolve) => setTimeout(resolve, 500));
  return true;
}

function reopen(launcher) {
  const env = { ...process.env };
  delete env.QM_APP_PID;
  const app = spawn(process.execPath, [path.join(launcher, "quartermaster.js")], { cwd: os.homedir(), detached: true, stdio: "ignore", env });
  app.on("error", () => {});
  app.unref();
}

async function main() {
  const { version, prefix, launcher, wait = "", result, log } = options(process.argv.slice(2));
  fs.mkdirSync(path.dirname(result), { recursive: true });
  const done = (ok, message) =>
    fs.writeFileSync(result, JSON.stringify({ version, ok, ...(message ? { message } : {}), at: new Date().toISOString() }) + "\n");
  const out = fs.openSync(log, "w");
  const say = (line) => fs.writeSync(out, `${line}\n`);
  say(`Updating Quartermaster to ${version} (${new Date().toISOString()})`);

  if (!VERSION.test(version || "") || !prefix || !launcher || !result) {
    say("Not updated: the helper was given no version, prefix or launcher it could use.");
    done(false, "the update was not started: a bad version or folder");
    fs.closeSync(out);
    if (launcher) reopen(launcher);
    return;
  }
  const pids = wait.split(",").filter(Boolean).map(Number);
  if (!(await exited(pids))) {
    say("Not updated: Quartermaster did not close within two minutes.");
    done(false, "Quartermaster did not close, so the update was not installed");
    fs.closeSync(out);
    return;
  }

  const npm = npmCommand();
  const args = [...npm.args, ...installArgs(prefix, version)];
  say(`> npm ${installArgs(prefix, version).join(" ")}`);
  const run = spawnSync(npm.command, npm.shell ? args.map(quote) : args, {
    cwd: os.homedir(),
    stdio: ["ignore", out, out],
    windowsHide: true,
    shell: npm.shell,
  });
  if (run.error) {
    say(`npm did not start: ${run.error.message}`);
    done(false, `npm did not start: ${run.error.message}`);
  } else if (run.status !== 0) {
    say(`npm install exited with code ${run.status}`);
    done(false, `npm install exited with code ${run.status}`);
  } else {
    say(`Updated to ${version}.`);
    done(true);
  }
  fs.closeSync(out);
  reopen(launcher);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
