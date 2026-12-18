import { previousOutputs, searchEvidence, verifiedText } from "../context/evidence-search.ts";
import { Type } from "@mariozechner/pi-ai";
import { FileOutputStore, OutputRefError, lineCount, type OutputStore } from "../context/output-store.ts";
import { CappedLines } from "./cap.ts";
import { outputCapOf, type ToolContext, type UndescribedTool } from "./context.ts";

/**
 * `result_search` (milestone 7B, ticket 04): search one of the session's
 * stored outputs (the Output Store) by regex, or read a range of its lines,
 * after a preview rule shortened it or masking stopped resending it. It reaches
 * the current session by default. A separately enabled handoff can also name its predecessor. A
 * path outside its folder or a hash it does not hold is refused.
 *
 * Off unless `tools.result_search` is on: `read` with a range and `grep` can
 * already reach a stored output by its path, and a resident tool costs every
 * request its definition. Its own results are stored like any tool's; one of
 * them can be searched in turn, as any stored text can.
 */

/** The most matching lines one call returns; past it, the rest are counted. */
export const MAX_MATCHES = 100;
/** Characters of one line shown; a longer line (minified code, one-line JSON) is cut, and says so. */
const LINE_CHARS = 500;
/** Lines shown of a stored output when neither a pattern nor a range is given. */
const FIRST_LINES = 10;

const parameters = Type.Object({
  sha256: Type.Optional(Type.String({ description: "Hash prefix (8+) or path" })),
  queries: Type.Optional(Type.Array(Type.String(), { description: "1–6 word searches" })),
  previous: Type.Optional(Type.Boolean({ description: "Prior handoff" })),
  pattern: Type.Optional(Type.String({ description: "Regex" })),
  lines: Type.Optional(Type.String({ description: 'e.g. 120-180' })),
});

const shownLine = (n: number, line: string) =>
  `${n}\t${line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}… [${line.length - LINE_CHARS} more characters]` : line}`;

/** `"120-180"`, `"120"` or `"120-"`, as the first and last line wanted (from 1); undefined when it is none of these. */
export function lineRange(range: string): { first: number; last: number } | undefined {
  const match = /^\s*(\d+)\s*(?:(-)\s*(\d*))?\s*$/.exec(range);
  if (!match) return undefined;
  const first = Number(match[1]);
  const last = match[2] === undefined ? first : match[3] ? Number(match[3]) : Infinity;
  if (first < 1 || last < first) return undefined;
  return { first, last };
}

export function resultSearchTool(context: ToolContext, store: () => OutputStore, parent?: string): UndescribedTool<typeof parameters> {
  return {
    name: "result_search",
    readOnly: true,
    label: "Result search",
    parameters,
    async execute(_id, { sha256: ref, pattern, lines: range, queries, previous }, signal) {
      let source = store();
      if (previous) {
        if (!parent || !(source instanceof FileOutputStore)) throw Error("No previous handoff enabled");
        source = await previousOutputs(source, parent, context.cwd);
      }
      if (queries) {
        if (pattern !== undefined || range !== undefined) throw Error("Use queries separately from pattern and lines");
        if (!(source instanceof FileOutputStore)) throw Error("Search requires a session output folder");
        const limit = ref === undefined ? undefined : source.find(ref);
        if (ref !== undefined && !limit) throw Error("No stored output with that reference");
        const { text, ...details } = await searchEvidence(source, queries, outputCapOf(context), signal,
          limit ? new Set([limit.sha256]) : undefined);
        return { content: [{ type: "text", text }], details };
      }
      if (!ref) throw Error("Give sha256 or queries");
      let found;
      try {
        found = source.find(ref);
      } catch (error) {
        if (error instanceof OutputRefError) throw new Error(error.message);
        throw error;
      }
      const text = found && (previous && source instanceof FileOutputStore
        ? await verifiedText(source, found.sha256, 4 * 1024 * 1024) : source.get(found.sha256));
      if (!found || text === undefined) {
        throw new Error(`No stored output ${ref} in this session. Give the sha256 or the path from a shortened result's notice or a "not resent" line.`);
      }
      let regex: RegExp | undefined;
      if (pattern !== undefined) {
        try {
          // Accept a leading case flag often used by grep clients. Keep all
          // other patterns on the normal JavaScript validation path.
          regex = pattern.startsWith("(?i)") ? new RegExp(pattern.slice(4), "i") : new RegExp(pattern);
        } catch (error) {
          throw new Error(`Invalid pattern ${JSON.stringify(pattern)}: ${error instanceof Error ? error.message : String(error)}. Give a JavaScript regular expression, such as "error|failed".`);
        }
      }
      const wanted = range === undefined ? undefined : lineRange(range);
      if (range !== undefined && !wanted) throw new Error(`Invalid lines ${JSON.stringify(range)}: give a range such as "120-180", one line such as "120", or "120-" for the rest.`);

      const all = text.split("\n");
      if (text.endsWith("\n")) all.pop();
      const total = lineCount(text);
      const name = found.sha256.slice(0, 12);
      const details = { sha256: found.sha256 };

      if (!regex && !wanted) {
        const tools = [...new Set(found.from.map((from) => from.toolName))];
        const by = tools.length > 0 ? ` of ${tools.join(", ")}` : "";
        const head = new CappedLines(outputCapOf(context));
        for (const [index, line] of all.slice(0, FIRST_LINES).entries()) if (!head.add(shownLine(index + 1, line))) break;
        const more = total > head.lines.length ? `\n[lines 1-${head.lines.length} of ${total}: give pattern or lines for more]` : "";
        return { content: [{ type: "text", text: `Stored output ${name}${by}: ${text.length} characters, ${total} lines.\n${head.lines.join("\n")}${more}` }], details };
      }

      const first = wanted?.first ?? 1;
      const last = Math.min(wanted?.last ?? total, total);
      const out = new CappedLines(outputCapOf(context));
      if (!regex) {
        if (first > total) return { content: [{ type: "text", text: `[no lines: stored output ${name} has ${total}]` }], details };
        let shownTo = first - 1;
        for (let n = first; n <= last && out.add(shownLine(n, all[n - 1]!)); n++) shownTo = n;
        const which = `[lines ${first}-${shownTo} of ${total}${shownTo < last ? `: the cap stopped here, ask for "${shownTo + 1}-${last}"` : ""}]`;
        return { content: [{ type: "text", text: `${out.lines.join("\n")}\n${which}` }], details };
      }

      let matches = 0;
      let shown = 0;
      for (let n = first; n <= last; n++) {
        if (!regex.test(all[n - 1]!)) continue;
        matches++;
        if (shown < MAX_MATCHES && out.add(shownLine(n, all[n - 1]!))) shown++;
      }
      const where = wanted ? ` in lines ${first}-${last}` : "";
      if (matches === 0) return { content: [{ type: "text", text: `No line of stored output ${name}${where} matches ${JSON.stringify(pattern)}. It has ${total} lines.` }], details };
      const rest = matches - shown;
      const summary = `[${matches} matching line${matches === 1 ? "" : "s"}${where} of ${total}${rest > 0 ? `; ${rest} more not shown: narrow the pattern or give lines` : ""}]`;
      return { content: [{ type: "text", text: `${out.lines.join("\n")}\n${summary}` }], details };
    },
  };
}
