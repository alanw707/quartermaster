export function failedExit(details: unknown): number | undefined {
  const code = (details as { exitCode?: unknown } | undefined)?.exitCode;
  return typeof code === "number" && code !== 0 ? code : undefined;
}

const DIAGNOSTIC = /(?:\b(?:\w*(?:error|exception)|warn(?:ing)?|fatal|panic|traceback|failure)\s*[:!]|^\s*(?:\w*(?:error|exception)|warn(?:ing)?|fatal|panic|traceback|failed)(?:\s|$)|\[(?:error|warn(?:ing)?|fatal|fail)\]|\(fail\)|\b(?:err!|access denied|permission denied)|^\s*at\s+\S+.*:\d+|\b[A-Z]{1,6}\d{3,6}:)/im;

// Some runners report failures on stdout even when their wrapper exits zero.
// Match named failures rather than every "failed" (e.g. "0 failed").
const FAILURE_REPORT = /(?:^[ \t]*fail\b|\b(?:assertion|build|compilation|test suite)\s+failed\b)/im;

export function hasDiagnostic(text: string): boolean {
  const plain = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  return DIAGNOSTIC.test(plain) || FAILURE_REPORT.test(plain);
}
