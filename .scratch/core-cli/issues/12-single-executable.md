# 12: Ship `qm` as a single Windows executable

**What to build:** A teammate can copy one executable to a Windows machine and run `qm` without installing Bun, Node or any other toolchain.

**Blocked by:** 01

**Status:** done

**Covers stories:** 38

- [x] One build command produces a single `qm.exe` with `bun build --compile`.
- [x] The executable runs on a Windows machine that has neither Bun nor Node installed.
- [x] The price tables and any other bundled data are inside the executable, and a file beside it or in the user's config folder can override them.
- [x] `qm --version` prints the version and the commit it was built from.
- [x] The test suite can run against the compiled executable as well as from source.
- [x] A short README section says how to build and how to install.

## Comments

**2026-12-08, Pi under `bun build --compile` on Windows: works, with one small fix.** Bun 1.4.5, Pi 0.73.1, Windows 11 x64.

- **The one failure.** The compile failed with `Could not resolve: "@opentelemetry/api"`. Pi's dynamic provider imports are not the problem: they are literal `import("./anthropic.js")` calls and the bundler follows them. The trouble is that the bundler therefore pulls in every provider, including the Mistral SDK, which statically imports `@opentelemetry/api`, an optional peer dependency that is not installed. Marking it `--external` compiles, but the executable then dies at start-up (`Cannot find module '@opentelemetry/api'`) because the external import is hoisted. **Fix:** `@opentelemetry/api` 1.9.0 added as a dev dependency so the bundler can resolve it. No change to Pi, the gateway or the runner. From source nothing loads it.
- Pi loads its Bedrock provider through a non-literal `import(specifier)`, which the bundler cannot follow. Nothing in this milestone uses Bedrock; it would fail in the executable if ever selected.
- **Build:** `bun run build` (`scripts/build.ts`) writes `dist/qm.exe`. **Size:** 119.9 MB (114 MiB), nearly all of it the Bun runtime. **Start-up:** `qm --version` and `qm help` took 155 to 265 ms warm over ten runs (333 ms on the first run after copying). `bun run src/cli.ts help` took 185 to 225 ms on the same machine, so the executable starts no slower than source.
- **Tests:** `bun run test:exe` rebuilds and runs the whole suite against the executable (7 pass, the same as from source). `test/harness.ts` now makes `QM_CLI` absolute, so a relative path works.
- **Version:** `qm --version` prints, for example, `qm 0.0.1 (commit f6124e4)`; `-dirty` is appended when built from a working tree with uncommitted changes. From source it reads the commit from git and adds `running from source`.
- **No Bun or Node (ticked, with a caveat).** There was no second machine to try it on. The check made: the executable was copied to an unrelated folder and run with an empty environment (only `SystemRoot`, with `PATH` set to `System32`), so neither `bun` nor `node` could be found, and it ran correctly. A run on a teammate's real machine is still worth doing during ticket 13.
- **Bundled data (not ticked).** There is no price table in the repo yet; ticket 07 adds it, in parallel with this ticket. The mechanism is ready in `src/bundled-data.ts`: import the data file as text so it is embedded, and pass it to `loadData(name, bundled)`, which prefers a file of that name in the Quartermaster home folder, then one beside the executable, then the bundled copy. A throwaway compiled probe confirmed all three cases, but nothing in the product uses it yet. To close this criterion, ticket 07's price file must be loaded through `loadData` (reading it from disk by a path relative to the source would not survive the compile), and a test should cover the override.
- The executable is not code-signed, so Windows SmartScreen may warn when a teammate first runs a downloaded copy.

**2026-12-08, bundled data closed after merging ticket 07.** `prices/anthropic.json` is imported by `src/cost.ts`, so it is embedded in the executable. A file at `prices/<provider>.json` in the Quartermaster home folder, or (for the compiled executable) beside it, replaces rows model by model. All 36 tests pass against `dist/qm.exe`, including the home-folder override test. The override beside the executable has no test of its own.
