import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, validateToolArguments } from "@mariozechner/pi-ai";

/**
 * The lookup (milestone five, ticket 02; ADR-0014). Only some tools are sent
 * in full; the rest sit behind two built-in tools:
 *
 *   - `tool_search { query }` ranks the hidden tools by name and description
 *     and answers the best matches, each with its JSON schema, as a tool
 *     result: a schema reaches the model only through the record;
 *   - `use_tool { name, arguments }` checks `arguments` against the named
 *     tool's schema and runs it.
 *
 * `tool_search`'s description names what is behind it, one line per source
 * (`catalogueText`), filled into `tools/tool_search.md`'s `{{catalogue}}`
 * when the session starts. Both definitions are fixed for the session, so
 * the tool definitions stay byte-identical in every request (ADR-0006).
 *
 * Permissions are checked on the inner tool, by its own name: the runner asks
 * `inner()` which call a `use_tool` call makes (runner.ts `checkPermission`).
 */

/** The tool that searches what is behind the lookup. */
export const TOOL_SEARCH = "tool_search";
/** The tool that calls a tool behind the lookup by its name. */
export const USE_TOOL = "use_tool";

/** A tool behind the lookup, with where it came from: an extension's name, or `built-in`. */
export type HiddenTool = { tool: AgentTool<any>; source: string };
/** What the catalogue needs of a hidden tool: its name and source, before its description is known. */
export type CatalogueEntry = { tool: { name: string }; source: string };

/** The source a built-in tool behind the lookup (`tools.lookup`) is listed under. */
export const BUILTIN_SOURCE = "built-in";

/** `tools.core` and `tools.lookup`: the tools promoted to a full definition, and the built-ins put behind the lookup. */
export type ToolLists = { core: readonly string[]; lookup: readonly string[] };

/**
 * Which tools are sent in full and which sit behind the lookup (ADR-0014).
 * Sent: the built-ins `tools.lookup` leaves out, then the extension tools
 * `tools.core` names. Hidden: every other extension tool, then the built-ins
 * `tools.lookup` names, which is the catalogue's order. Each keeps its order within its kind.
 */
export function splitTools<T extends { name: string }>(builtins: readonly T[], extensions: readonly T[], lists: ToolLists): { sent: T[]; hidden: T[] } {
  return {
    sent: [...builtins.filter((t) => !lists.lookup.includes(t.name)), ...extensions.filter((t) => lists.core.includes(t.name))],
    hidden: [...extensions.filter((t) => !lists.core.includes(t.name)), ...builtins.filter((t) => lists.lookup.includes(t.name))],
  };
}

// Share an existing catalogue, but never pay for two lookup tools just
// to hide one search. Respect explicit lookup and core placement.
export function evidencePlacement(
  builtins: readonly {name: string}[], extensions: readonly {name: string}[],
  lists: ToolLists, late: readonly string[], enabled: boolean,
) {
  const name = "result_search";
  if (!enabled || !builtins.some(t => t.name === name) || lists.lookup.includes(name) || lists.core.includes(name))
    return { lists, compact: false };
  if (late.length || splitTools(builtins, extensions, lists).hidden.length)
    return { lists: { ...lists, lookup: [...lists.lookup, name] }, compact: false };
  return { lists, compact: true };
}

/** A single-purpose entry point for sessions with no shared tool catalogue.
 * Its help is delivered as a result only on request, never in the stable prefix.
 * Advanced calls use the same argument validator and implementation as lookup.
 */
export function compactSearch(tool: AgentTool<any>): AgentTool<any> {
  if (tool.name !== "result_search") return tool;
  return {
    ...tool, description: "Search stored outputs, one query per line. ? for options.",
    parameters: Type.Object({ query: Type.String() }),
    async execute(id, input, signal, update) {
      const { query } = input as { query: string };
      if (query.trim() === "?") return { content: [{ type:"text", text:
        "Enter words, one search per line, or a JSON object encoded in query. " +
        describeMatch({tool, source:BUILTIN_SOURCE}) }], details: {} };
      const args = query.trimStart().startsWith("{") ? JSON.parse(query) : { queries: query.trim().split(/\r?\n/) };
      const checked = validateToolArguments(tool, {type:"toolCall", id, name:tool.name, arguments:args});
      return tool.execute(id, checked, signal, update);
    },
  };
}

/** How many of a source's tool names its catalogue line shows. */
const NAMES_SHOWN = 5;
/** How many matches `tool_search` answers. */
const MATCHES = 5;

/**
 * A source of tools behind the lookup not known when the session starts:
 * the first `tool_search` lists
 * its tools, which join the lookup for the rest of the session.
 */
export type LateSource = { name: string; list(): Promise<HiddenTool[]> };

/**
 * The catalogue: one line per source, in the order first seen, `<source> (<n> tools): <first few names>`,
 * then one per late source, whose tools a search lists.
 */
export function catalogueText(hidden: readonly CatalogueEntry[], late: readonly string[] = []): string {
  const bySource = new Map<string, string[]>();
  for (const { tool, source } of hidden) bySource.set(source, [...(bySource.get(source) ?? []), tool.name]);
  return [...bySource]
    .map(([source, names]) => {
      const shown = names.slice(0, NAMES_SHOWN).join(", ") + (names.length > NAMES_SHOWN ? ", …" : "");
      return `${source} (${names.length} tool${names.length === 1 ? "" : "s"}): ${shown}`;
    })
    .concat(late.map((source) => `${source} (tools not listed yet: a search lists them)`))
    .join("\n");
}

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * The hidden tools that match `query`, best first, at most `MATCHES`. Each
 * word of the query scores: the whole name 8, a word of the name 4, part of
 * the name 2, a word of the description or the source 1. Ties keep the
 * catalogue's order. A tool no word matches is left out.
 */
export function searchTools(query: string, hidden: readonly HiddenTool[]): HiddenTool[] {
  const asked = words(query);
  const scored = hidden.map((entry, index) => {
    const name = entry.tool.name.toLowerCase();
    const nameWords = words(name);
    const other = new Set([...words(entry.tool.description), ...words(entry.source)]);
    let score = 0;
    for (const word of asked) {
      if (word === name) score += 8;
      else if (nameWords.includes(word)) score += 4;
      else if (name.includes(word)) score += 2;
      if (other.has(word)) score += 1;
    }
    return { entry, index, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MATCHES)
    .map((s) => s.entry);
}

/** One match as `tool_search` answers it. */
function describeMatch({ tool, source }: HiddenTool): string {
  return `${tool.name} (from ${source})\n${tool.description}\nArguments (JSON schema): ${JSON.stringify(tool.parameters)}`;
}

/** The lookup's two tools, and which call a `use_tool` call makes. */
export type Lookup = {
  /** `tool_search` then `use_tool`, with the descriptions given. */
  tools: AgentTool<any>[];
  /**
   * The call `use_tool`'s arguments make: the inner tool's name and its
   * arguments, checked against its schema (a copy: the call's own arguments,
   * which are in the recorded message, are never changed). Throws, saying
   * what is wrong, for a name that is not behind the lookup or arguments
   * that do not match.
   */
  inner(args: unknown): { name: string; arguments: unknown };
};

/**
 * The lookup over `hidden`. `descriptions` are the two tools' descriptions
 * as sent, their prompt files already filled (prompts.ts `sessionPrompts`).
 */
export function createLookup(
  given: readonly HiddenTool[],
  descriptions: { toolSearch: string; useTool: string },
  late: { sources: readonly LateSource[]; added(source: string, tools: HiddenTool[]): void } = { sources: [], added() {} },
): Lookup {
  // Late sources' tools join both once listed, so a later search finds them and use_tool calls them.
  const hidden = [...given];
  const byName = new Map(hidden.map((entry) => [entry.tool.name, entry.tool]));
  // Each late source is listed once a session; one that fails says why in that search's answer, and is not asked again.
  const listing = new Map<string, Promise<string | undefined>>();
  const listLate = async (): Promise<string[]> => {
    const notes = await Promise.all(
      late.sources.map((source) => {
        let pending = listing.get(source.name);
        if (!pending) {
          pending = source.list().then(
            (tools) => {
              const fresh = tools.filter((entry) => !byName.has(entry.tool.name));
              for (const entry of fresh) {
                hidden.push(entry);
                byName.set(entry.tool.name, entry.tool);
              }
              late.added(source.name, fresh);
              return undefined;
            },
            (error) => `The tools of ${source.name} could not be listed: ${error instanceof Error ? error.message : String(error)}`,
          );
          listing.set(source.name, pending);
        }
        return pending;
      }),
    );
    return notes.filter((note): note is string => note !== undefined);
  };

  const inner = (args: unknown) => {
    const { name, arguments: given } = (args ?? {}) as { name?: unknown; arguments?: unknown };
    const tool = typeof name === "string" ? byName.get(name) : undefined;
    if (!tool) throw new Error(`There is no tool named "${String(name)}" behind tool_search. Search for the tool you need first, and use a name it gives.`);
    // validateToolArguments may coerce in place, so it is given a copy.
    const cloned = structuredClone(given ?? {});
    const copy = tool.prepareArguments ? tool.prepareArguments(cloned) : cloned;
    const checked = validateToolArguments(tool, { type: "toolCall", id: "", name: tool.name, arguments: copy as Record<string, any> });
    return { name: tool.name, arguments: checked };
  };

  const toolSearch: AgentTool<any> & { readOnly: true } = {
    name: TOOL_SEARCH,
    readOnly: true,
    label: "Tool search",
    description: descriptions.toolSearch,
    parameters: Type.Object({ query: Type.String({ description: "A few words for what the tool should do, or its name." }) }),
    async execute(_id, args) {
      const { query } = args as { query: string };
      const notes = await listLate();
      const found = searchTools(query, hidden);
      if (found.length === 0) {
        const answer = `No tool matches "${query}". Behind tool_search:\n${catalogueText(hidden)}`;
        return { content: [{ type: "text", text: notes.length > 0 ? answer + "\n\n" + notes.join("\n") : answer }], details: {} };
      }
      let text = `${found.length === 1 ? "1 tool matches" : `${found.length} tools match`} "${query}". Call one with use_tool.`;
      const definitions = found.map(entry => {
        text += "\n\n";
        const start = text.length;
        text += describeMatch(entry);
        return { name: entry.tool.name, source: entry.source, start, end: text.length };
      });
      if (notes.length > 0) text += "\n\n" + notes.join("\n");
      return { content: [{ type: "text", text }], details: { lookupDefinitions: { version: 1, definitions } } };
    },
  };

  const useTool: AgentTool<any> = {
    name: USE_TOOL,
    label: "Use tool",
    description: descriptions.useTool,
    parameters: Type.Object({
      name: Type.String({ description: "The tool's name, as tool_search gave it." }),
      arguments: Type.Record(Type.String(), Type.Unknown(), { description: "The tool's arguments, matching its schema." }),
    }),
    async execute(id, args, signal, onUpdate) {
      const call = inner(args);
      return byName.get(call.name)!.execute(id, call.arguments, signal, onUpdate);
    },
  };

  return { tools: [toolSearch, useTool], inner };
}
