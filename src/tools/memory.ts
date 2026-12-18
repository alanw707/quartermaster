import { Type } from "@mariozechner/pi-ai";
import type { UndescribedTool } from "./context.ts";
import type { SessionMemory } from "../memory/session.ts";

/**
 * `memory_search` and `memory_get` (ADR-0015): read-only, never asked about,
 * and included when there is memory to search. Each reads
 * through the session's memory (memory/session.ts).
 */

/** What the memory tools read through: the session's memory. Without one (a prompt preview), calling them fails. */
export type MemoryHost = Pick<SessionMemory, "search" | "get">;

const unavailable: MemoryHost = {
  search: () => {
    throw new Error("Memory is not available here.");
  },
  get: () => {
    throw new Error("Memory is not available here.");
  },
};

const searchParameters = Type.Object({
  query: Type.String({ description: "Words to look for in memories' descriptions, tags and text." }),
  kind: Type.Optional(
    Type.Union([Type.Literal("memory"), Type.Literal("handoff")], {
      description: 'What to search: "memory" (the default) for lasting facts, "handoff" for the Handoffs of earlier sessions in this folder.',
    }),
  ),
});

export function memorySearchTool(host: MemoryHost = unavailable): UndescribedTool<typeof searchParameters> {
  return {
    name: "memory_search",
    readOnly: true,
    label: "Search memory",
    parameters: searchParameters,
    async execute(_id, { query, kind }) {
      const matches = host.search(query, kind ?? "memory");
      const text =
        matches.length === 0
          ? `No ${kind === "handoff" ? "Handoffs" : "memories"} match "${query}".`
          : matches.map((m) => `- ${m.id}${m.type ? ` [${m.type}]` : ""} ${m.description} (score ${m.score.toFixed(2)}${m.marks ? `; ${m.marks.join("; ")}` : ""})`).join("\n");
      return { content: [{ type: "text", text }], details: { matches: matches.map(({ id, path, hash, score, marks }) => ({ id, path, hash, score, ...(marks ? { marks } : {}) })) } };
    },
  };
}

const getParameters = Type.Object({
  id: Type.String({ description: "The memory's id, as the memory index, a recall note or memory_search gives it." }),
});

export function memoryGetTool(host: MemoryHost = unavailable): UndescribedTool<typeof getParameters> {
  return {
    name: "memory_get",
    readOnly: true,
    label: "Read memory",
    parameters: getParameters,
    async execute(_id, { id }) {
      const found = host.get(id);
      if (!found) throw new Error(`There is no memory with the id ${id}.`);
      if ("gone" in found) {
        const { gone } = found;
        throw new Error(
          found.why === "retired"
            ? `Memory ${id} is retired: it is kept on disk but no longer recalled.`
            : found.why === "superseded"
            ? `The memory ${id} was superseded by ${gone.supersededBy}; read that one instead.`
            : `The memory ${id} expired on ${gone.expires} and no longer holds.`,
        );
      }
      const { doc, marks } = found;
      const head =
        doc.kind === "handoff"
          ? [`id: ${doc.id}`, `kind: handoff`, `description: ${doc.description}`, "evidence: historical report"]
          : [
              `id: ${doc.id}`,
              `type: ${doc.type}`,
              `whose: ${doc.layer === "project" ? "the project's" : "the user's"}`,
              `description: ${doc.description}`,
              ...(marks ? [`Check before relying on this memory (${marks.join("; ")}).`] : []),
              ...(doc.tags.length > 0 ? [`tags: ${doc.tags.join(", ")}`] : []),
            ];
      const text = `${head.join("\n")}\n\n${doc.body}`;
      return { content: [{ type: "text", text }], details: { id: doc.id, path: doc.path, hash: doc.hash, ...(marks ? { marks } : {}) } };
    },
  };
}
