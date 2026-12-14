import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The bundled page: its HTML and CSS, the entry script (`app.js`), and the chunks it loads on demand by path, e.g. `chunks/typescript-ab12.js`. */
export type BundledUi = { html: string; js: string; css: string; chunks: Record<string, string> };

/**
 * Bundles the page in `ui/` with Bun's bundler. Imported as a macro
 * (`with { type: "macro" }`), so it runs when the code is bundled: at
 * `bun build --compile` the page is built once and inlined into the
 * executable as strings; when running from source it runs as the module
 * loads. Either way no file beside the executable is needed.
 *
 * The bundle is split: what the page imports with `import()` (the
 * highlighter's languages, ticket 09) becomes chunks of its own, fetched only
 * when a reply needs them. `qm serve` serves them under `/chunks/`.
 *
 * Bun.build cannot be called from inside a macro (the bundler would wait on
 * itself), so the bundler is run as `bun build` in a child process.
 */
/**
 * The stylesheet with each `url("fonts/<name>.woff2")` replaced by the font
 * itself as a data URL, so the page's fonts (ui/fonts/) travel inside the
 * one stylesheet: nothing more to serve, and nothing beside the executable.
 */
function inlineFonts(css: string, ui: string): string {
  return css.replace(/url\("fonts\/([\w.-]+\.woff2)"\)/g, (_, name: string) => {
    const font = readFileSync(join(ui, "fonts", name)).toString("base64");
    return `url("data:font/woff2;base64,${font}")`;
  });
}

export function bundleUi(): BundledUi {
  const ui = join(import.meta.dir, "..", "..", "ui");
  const out = mkdtempSync(join(tmpdir(), "qm-ui-"));
  try {
    // The page is Preact in TSX; its JSX settings are ui/tsconfig.json's, which Bun reads.
    const build = Bun.spawnSync(
      [
        process.execPath,
        "build",
        join(ui, "main.tsx"),
        "--target=browser",
        "--format=esm",
        "--minify",
        "--splitting",
        `--outdir=${out}`,
        "--entry-naming=app.[ext]",
        "--chunk-naming=chunks/[name]-[hash].[ext]",
      ],
      { env: { ...process.env, BUN_BE_BUN: "1" } },
    );
    if (build.exitCode !== 0) throw new Error(`the page did not build:\n${build.stderr.toString()}`);
    const chunks: Record<string, string> = {};
    const dir = join(out, "chunks");
    for (const name of (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).filter((e) => e.isFile()).map((e) => e.name)) {
      chunks[`chunks/${name}`] = readFileSync(join(dir, name), "utf8");
    }
    return {
      html: readFileSync(join(ui, "index.html"), "utf8"),
      js: readFileSync(join(out, "app.js"), "utf8"),
      css: readFileSync(join(ui, "..", "node_modules", "@xterm", "xterm", "css", "xterm.css"), "utf8") + "\n" + inlineFonts(readFileSync(join(ui, "style.css"), "utf8"), ui),
      chunks,
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
