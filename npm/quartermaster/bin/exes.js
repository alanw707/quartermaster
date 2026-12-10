// Finds the platform package that npm installed beside this one, as an
// optionalDependency whose `os` and `cpu` match this machine (the esbuild pattern),
// and says how this launcher was installed (`installEnv`).
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const PLATFORM_PACKAGE = `@alanw707/quartermaster-${process.platform}-${process.arch}`;

/** The folder holding quartermaster.exe and qm.exe; exits with a hint when it is missing. */
function exeFolder() {
  try {
    return path.dirname(require.resolve(`${PLATFORM_PACKAGE}/package.json`));
  } catch {
    const supported = "Windows x64";
    console.error(
      process.platform === "win32" && process.arch === "x64"
        ? `${PLATFORM_PACKAGE} is not installed. npm skips optional dependencies with --no-optional or omit=optional; reinstall without it.`
        : `Quartermaster runs on ${supported} only; this is ${process.platform} ${process.arch}.`,
    );
    process.exit(1);
  }
}

/**
 * How this launcher was installed, as environment variables for the exes it
 * starts (src/update.ts reads them; the app's core inherits them):
 *
 *   QM_INSTALL           "npm": a global install, which can update itself;
 *                        "npx": npm's `_npx` cache (`npx …@latest` fetches the newest already);
 *                        "npm-local": a project's node_modules, which its package.json governs
 *   QM_INSTALL_VERSION   this package's version
 *   QM_INSTALL_PREFIX    npm's global prefix, for "npm": the folder holding node_modules and the shims
 *   QM_INSTALL_LAUNCHER  this bin folder, which holds update.js
 *   QM_INSTALL_NODE      the node running this
 *
 * On Windows npm puts a global package in `<prefix>\node_modules\<name>` and
 * its shims (`quartermaster.cmd`, `qm.cmd`) in `<prefix>`; a project's copy
 * has its shims in `node_modules\.bin` instead.
 */
function installEnv(bin = __dirname) {
  const pkg = path.dirname(bin);
  const { version } = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
  const env = { QM_INSTALL: "npm-local", QM_INSTALL_VERSION: version, QM_INSTALL_LAUNCHER: bin, QM_INSTALL_NODE: process.execPath };
  if (pkg.split(/[\\/]/).includes("_npx")) env.QM_INSTALL = "npx";
  else {
    const modules = path.dirname(path.dirname(pkg));
    const prefix = path.dirname(modules);
    const shim = ["quartermaster.cmd", "qm.cmd", "quartermaster", "qm"].some((name) => fs.existsSync(path.join(prefix, name)));
    if (path.basename(modules) === "node_modules" && shim) {
      env.QM_INSTALL = "npm";
      env.QM_INSTALL_PREFIX = prefix;
    }
  }
  return env;
}

module.exports = { exeFolder, installEnv };
