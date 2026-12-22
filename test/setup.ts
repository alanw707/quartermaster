import { setDefaultTimeout } from "bun:test";

// Most tests spawn qm (and often a fake provider and a core); under load, on CI's runner, or against
// the compiled executable (test:exe), that can pass Bun's 5-second default. 30 seconds, as the tests
// that give their own timeout do.
//
// Bun 1.4.5 applies setDefaultTimeout from a preload to the first test file only, and ignores a
// `timeout` in bunfig.toml: every later file was back at 5 seconds (0.2.0's CI failures). The
// `--timeout 30000` flag, in package.json's test scripts and CI, sets it for every file; this
// line stays for the first file of a plain `bun test`.
setDefaultTimeout(30_000);

// A session has a PowerShell ready before its first command (shell-invocation.ts `warmShell`). The tests
// start hundreds of sessions, most of which run none: left out but where a test turns it on.
process.env.QM_SHELL_WARMUP ??= "0";
// Nor does the app ask for a suggested message, but in its own tests (suggestions.test.ts).
process.env.QM_SUGGESTIONS ??= "0";
