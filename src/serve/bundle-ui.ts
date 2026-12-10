import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Bundles the page in `ui/` with Bun's bundler. Imported as a macro
 * (`with { type: "macro" }`), so it runs when the code is bundled: at
 * `bun build --compile` the page is built once and inlined into the
 * executable as strings; when running from source it runs as the module
 * loads. Either way no file beside the executable is needed.
 *
 * Bun.build cannot be called from inside a macro (the bundler would wait on
 * itself), so the bundler is run as `bun build` in a child process.
 */
export function bundleUi(): { html: string; js: string; css: string } {
  const ui = join(import.meta.dir, "..", "..", "ui");
  // The page is Preact in TSX; its JSX settings are ui/tsconfig.json's, which Bun reads.
  const build = Bun.spawnSync([process.execPath, "build", join(ui, "main.tsx"), "--target=browser", "--format=esm", "--minify"], {
    env: { ...process.env, BUN_BE_BUN: "1" },
  });
  if (build.exitCode !== 0) throw new Error(`the page did not build:\n${build.stderr.toString()}`);
  return {
    html: readFileSync(join(ui, "index.html"), "utf8"),
    js: build.stdout.toString(),
    css: readFileSync(join(ui, "style.css"), "utf8"),
  };
}
