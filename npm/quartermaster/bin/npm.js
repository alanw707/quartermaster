// How the launcher runs npm: the npm that came with this node, run by this node
// (no shell, so no quoting to get wrong); `npm` through the shell when that is
// not beside it. QM_UPDATE_NPM names a script to run in its place: for tests only.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

/** `{ command, args, shell }` for running npm with more arguments after `args`. */
function npmCommand(env = process.env) {
  if (env.QM_UPDATE_NPM) return { command: process.execPath, args: [env.QM_UPDATE_NPM], shell: false };
  const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (fs.existsSync(cli)) return { command: process.execPath, args: [cli], shell: false };
  return { command: process.platform === "win32" ? "npm.cmd" : "npm", args: [], shell: true };
}

/**
 * The arguments that install `version` of the launcher package into the global prefix `prefix`.
 * `--prefer-online` has npm ask the registry again rather than trust a package document in its
 * own cache: one cached in the minutes before a release, which does not list the version yet,
 * makes npm skip the platform package without failing, though the app's check has just seen the
 * registry serve all of it (0.4.7, 11 December).
 */
function installArgs(prefix, version) {
  return ["install", "-g", "--prefer-online", "--prefix", prefix, `@alanw707/quartermaster@${version}`];
}

/** Quote an argument for cmd.exe, for the shell fallback. */
function quote(arg) {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

module.exports = { npmCommand, installArgs, quote };
