#!/usr/bin/env node
// `qm`: runs qm.exe with this terminal's stdin, stdout and stderr, and exits with its code.
// `qm update` is run here instead (self-update.js), since npm cannot replace qm.exe while it runs.
"use strict";
const { spawn } = require("node:child_process");
const path = require("node:path");
const { exeFolder, installEnv } = require("./exes.js");

if (process.argv[2] === "update") {
  require("./self-update.js")
    .qmUpdate(process.argv.slice(3))
    .then((code) => process.exit(code));
} else {
  const child = spawn(path.join(exeFolder(), "qm.exe"), process.argv.slice(2), {
    stdio: "inherit",
    windowsHide: false,
    env: { ...process.env, ...installEnv() },
  });
  // Ctrl+C reaches qm.exe too (it shares the console), and qm decides how to end; keep this process alive until it does.
  process.on("SIGINT", () => {});
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  child.on("error", (error) => {
    console.error(`Could not start qm.exe: ${error.message}`);
    process.exit(1);
  });
}
