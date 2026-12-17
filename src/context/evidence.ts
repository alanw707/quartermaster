/** A compact notation for repeated log lines. Only canonical, gapless counters
 * qualify. Never infer missing values or coalesce across a preview boundary. */
export function packCounters(text: string): string {
  if (text.length < 1600 || text.length > 2_000_000 || !text.startsWith("Exit code: 0\n\n")
    || text.includes("[stderr]") || text.includes("\x1b") || hasDiagnostic(text)) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]!;
    out.push(line);
    const match = /^([^\r\n]{8,160} )(0|[1-9]\d{0,11})(\r?)$/.exec(line);
    if (!match) continue;
    const prefix = match[1]!, cr = match[3]!;
    const start = Number(match[2]);
    const next = i;
    let end = start;
    while (i < lines.length && lines[i] === prefix + (end + 1) + cr) {
      i++;
      end++;
    }
    if (end - start < 15) {
      for (let j = next; j < i; j++) out.push(lines[j]!);
    } else {
      out.push("[Same line for each final integer " + (start + 1) + " through " + (end - 1) + " inclusive, step 1]" + cr, lines[i - 1]!);
    }
  }
  const packed = out.join("\n");
  return packed.length <= 0.7 * text.length ? packed : text;
}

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
