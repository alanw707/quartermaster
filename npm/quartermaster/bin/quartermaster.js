#!/usr/bin/env node
// `quartermaster` (and `npx @alanw707/quartermaster`): opens the desktop app and
// returns the terminal at once. The app starts qm.exe beside it as its core, which
// inherits `installEnv()`: how this was installed, for self-update.
"use strict";
const { spawn } = require("node:child_process");
const path = require("node:path");
const { exeFolder, installEnv } = require("./exes.js");

const app = path.join(exeFolder(), "quartermaster.exe");
const child = spawn(app, process.argv.slice(2), { detached: true, stdio: "ignore", env: { ...process.env, ...installEnv() } });
child.on("error", (error) => {
  console.error(`Could not start ${app}: ${error.message}`);
  process.exit(1);
});
child.on("spawn", () => child.unref());
