// Finds the platform package that npm installed beside this one, as an
// optionalDependency whose `os` and `cpu` match this machine (the esbuild pattern).
"use strict";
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

module.exports = { exeFolder };
