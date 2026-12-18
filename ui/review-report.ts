/**
 * A review report a goal's review step writes as its whole reply (the code-review skill's format):
 * a "Standards" section, a "Spec" section and one closing "Review total: …" line. Drawn folded behind
 * that total, as the goal's status already says the review ran.
 *
 * Folded only when the reply is the report and nothing else, so no answer text is ever hidden:
 * it opens on the Standards heading, has the Spec heading and no other, and ends on the total line.
 */
export type ReviewReport = { total: string; body: string };

const HEADING = /^#{1,6}[ \t]+(.+?)[ \t#]*$/;
const STANDARDS = /^standards$/i;
const SPEC = /^spec(?:ification)?$/i;

export function reviewReport(text: string): ReviewReport | undefined {
  const lines = text.trim().split(/\r?\n/);
  const total = lines.at(-1)?.trim() ?? "";
  if (!/^Review total:\s*\S/.test(total)) return undefined;
  const body = lines.slice(0, -1);
  // The total is its own paragraph.
  if (body.length < 2 || body.at(-1)!.trim() !== "") return undefined;
  const headings = body.map((line) => HEADING.exec(line.trim())?.[1]).filter((heading) => heading !== undefined);
  if (!STANDARDS.test(HEADING.exec(body[0]!.trim())?.[1] ?? "")) return undefined;
  if (!headings.some((heading) => SPEC.test(heading))) return undefined;
  if (!headings.every((heading) => STANDARDS.test(heading) || SPEC.test(heading))) return undefined;
  return { total, body: body.join("\n").trimEnd() };
}
