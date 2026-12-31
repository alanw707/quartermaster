import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The bundled page: its HTML and CSS, the entry script (`app.js`), the chunks it loads on demand by path, e.g.
 * `chunks/typescript-ab12.js`, and its fonts by content-hashed path, e.g. `fonts/CascadiaMono-0123abcd.woff2`,
 * each as base64 (a macro's value is text; `qm serve` decodes them once as it loads).
 */
export type BundledUi = { html: string; js: string; css: string; chunks: Record<string, string>; fonts: Record<string, string> };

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
 * The page with each font asked for in its head, beside the stylesheet. Text in
 * a font that arrives after the first paint is drawn again in it (`font-display:
 * swap`), and the desktop's server has a new port, so an empty cache, each launch.
 */
export function preloadFonts(html: string, fonts: Record<string, string>): string {
  const links = Object.keys(fonts).map((path) => `<link rel="preload" href="/${path}" as="font" type="font/woff2" crossorigin />`);
  return links.length ? html.replace("</head>", `  ${links.join("\n    ")}\n  </head>`) : html;
}

/**
 * The stylesheet with each `url("fonts/<name>.woff2")` pointing at the font's own path, named by its content
 * (`/fonts/<name>-<hash>.woff2`), and the fonts by that path (base64), so `qm serve` serves each once with a
 * long-lived immutable cache rather than inside every load of the stylesheet. They are built into the
 * executable as the page is: nothing beside it is needed.
 */
export function hashFonts(css: string, ui: string): { css: string; fonts: Record<string, string> } {
  const fonts: Record<string, string> = {};
  const hashed = css.replace(/url\("fonts\/([\w.-]+)\.woff2"\)/g, (_, name: string) => {
    const font = readFileSync(join(ui, "fonts", `${name}.woff2`));
    const path = `fonts/${name}-${createHash("sha256").update(font).digest("hex").slice(0, 12)}.woff2`;
    fonts[path] = font.toString("base64");
    return `url("/${path}")`;
  });
  return { css: hashed, fonts };
}

/**
 * The stylesheet without its comments and the white space it does not need: runs of
 * white space become one space, and none is kept around `{`, `}`, `;` and `,` or before
 * a `}`'s last `;`. Strings (a `content`, a font's data URL) are kept as they are. Not
 * Bun's own CSS minifier: it rewrites `:is()` for older browsers, which makes the sheet larger.
 */
export function minifyCss(css: string): string {
  const tight = "{};,";
  let out = "";
  /** White space seen since the last character kept: one space, unless beside a `{`, `}`, `;` or `,`. */
  let space = false;
  const keep = (text: string) => {
    if (space && out && !tight.includes(out.at(-1)!) && !tight.includes(text[0]!)) out += " ";
    space = false;
    // A rule's last declaration needs no `;`.
    if (text === "}" && out.endsWith(";")) out = out.slice(0, -1);
    out += text;
  };
  for (let i = 0; i < css.length; ) {
    const char = css[i]!;
    if (char === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 2;
      space = true;
    } else if (char === "\"" || char === "'") {
      let end = i + 1;
      while (end < css.length && css[end] !== char) end += css[end] === "\\" ? 2 : 1;
      keep(css.slice(i, end + 1));
      i = end + 1;
    } else if (/\s/.test(char)) {
      space = true;
      i++;
    } else {
      keep(char);
      i++;
    }
  }
  return out;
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
    const { css, fonts } = hashFonts(["style.css", "plan-activity.css"].map(name => readFileSync(join(ui, name), "utf8")).join("\n"), ui);
    return {
      html: preloadFonts(readFileSync(join(ui, "index.html"), "utf8"), fonts),
      js: readFileSync(join(out, "app.js"), "utf8"),
      css: minifyCss(readFileSync(join(ui, "..", "node_modules", "@xterm", "xterm", "css", "xterm.css"), "utf8") + "\n" + css),
      chunks,
      fonts,
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
