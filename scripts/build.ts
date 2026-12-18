/**
 * Builds the single executable: `bun run build` writes dist/qm.exe.
 * The commit it was built from is baked in for `qm --version`.
 *
 * The executable carries bytecode (`bytecode`, as ESM: `src/cli.ts` awaits at
 * the top level, which the CommonJS bytecode format refuses), so it starts
 * without parsing its 2,800 modules. Pi's providers that Quartermaster never
 * uses (Google, Vertex and Mistral, with their SDKs and OpenTelemetry) are
 * left out: Pi imports each only when a model of its API streams, and only
 * Anthropic, Copilot and Codex models are ever connected (`src/gateway.ts`).
 */
import { join } from "node:path";
import type { BunPlugin } from "bun";

const root = join(import.meta.dir, "..");
const outfile = join(root, "dist", process.platform === "win32" ? "qm.exe" : "qm");

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "ignore" });
  return result.exitCode === 0 ? result.stdout.toString().trim() : "";
}

let commit = git("rev-parse", "--short", "HEAD") || "unknown";
if (git("status", "--porcelain")) commit += "-dirty";

/** Pi's provider modules left out of the executable, by file under its `dist/providers`. */
export const UNUSED_PROVIDERS = ["google.js", "google-vertex.js", "mistral.js"];

/** Each unused provider module is replaced by one whose streams fail with a plain reason, should one ever be asked for. */
export const unusedProviders: BunPlugin = {
  name: "unused-pi-providers",
  setup(build) {
    const files = UNUSED_PROVIDERS.map((file) => file.replace(/[.-]/g, (c) => `\\${c}`)).join("|");
    build.onResolve({ filter: new RegExp(`^\\./(${files})$`) }, ({ path, importer }) => {
      if (!/[\\/]@mariozechner[\\/]pi-ai[\\/]dist[\\/]providers[\\/]/.test(importer)) return undefined;
      return { path, namespace: "unused-pi-provider" };
    });
    // The module's name comes from the list above, never from the resolved path, so the code is built from constants only.
    build.onLoad({ filter: /.*/, namespace: "unused-pi-provider" }, ({ path }) => ({
      loader: "js",
      contents: `const missing = () => { throw new Error(${JSON.stringify(`Pi's provider ${UNUSED_PROVIDERS.find((file) => path === `./${file}`) ?? "module"} is not built into qm`)}); };
export { missing as streamGoogle, missing as streamSimpleGoogle, missing as streamGoogleVertex, missing as streamSimpleGoogleVertex, missing as streamMistral, missing as streamSimpleMistral };`,
    }));
  },
};

if (import.meta.main) {
  const result = await Bun.build({
    entrypoints: [join(root, "src", "cli.ts"), join(root, "src", "serve", "history-worker.ts")],
    compile: { outfile },
    target: "bun",
    format: "esm",
    bytecode: true,
    define: { QM_BUILD_COMMIT: JSON.stringify(commit) },
    plugins: [unusedProviders],
    throw: false,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  // The extension API's types, beside the executable, for editors (milestone five, ticket 01).
  const types = join(root, "dist", "quartermaster-extension.d.ts");
  await Bun.write(types, Bun.file(join(root, "extensions", "quartermaster-extension.d.ts")));
  console.log(`Built ${outfile} at commit ${commit}, with ${types}`);
}
