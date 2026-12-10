#!/usr/bin/env node
// `qm`: runs qm.exe with this terminal's stdin, stdout and stderr, and exits with its code.
"use strict";
const { spawn } = require("node:child_process");
const path = require("node:path");
const { exeFolder } = require("./exes.js");

const child = spawn(path.join(exeFolder(), "qm.exe"), process.argv.slice(2), { stdio: "inherit", windowsHide: false });
// Ctrl+C reaches qm.exe too (it shares the console), and qm decides how to end; keep this process alive until it does.
process.on("SIGINT", () => {});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on("error", (error) => {
  console.error(`Could not start qm.exe: ${error.message}`);
  process.exit(1);
});
