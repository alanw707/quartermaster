/**
 * The retrospective (milestone five, ticket 10), a built-in extension written
 * against the same API as the developer's own.
 *
 * A last turn of the session, from the prompt file `RETRO.md` (resolved once,
 * when the session starts, and recorded with the message by source and hash),
 * in which the session's own model proposes what to remember and what to
 * change. It runs:
 *
 *   - on `/retro`;
 *   - when a session of `retro.minTurns` or more turns ends by `/end` (or the
 *     end of input) or by Handoff, while `retro.auto` is `"end"`. A Handoff
 *     ending adds `RETRO.md` to the one drafting turn, and the reply is split
 *     into the Handoff and the proposals.
 *
 * Before the turn it sends one recorded message: the five nearest memories for
 * each topic of the session (the developer's messages), the memories that may
 * be stale (milestone thirteen), and the memories unused for 60 days or past
 * their expiry, so the model can reconcile, or propose a conflict. The
 * reply's proposals block becomes `improvement_proposal` events (`qm.propose`).
 */
import type { ExtensionApi } from "../../src/extensions.ts";
import { localDay, memoryFilesIn, projectMemoryDir, readMemoryFile, userMemoryDir, type Memory } from "../../src/memory/files.ts";
import { activityReview } from "../../src/activity-review.ts";
import { MemoryIndex } from "../../src/memory/index.ts";
import { hashFiles, staleMemories, type StaleReason } from "../../src/memory/provenance.ts";
import { textOf } from "../../src/message-text.ts";
import { draftProposals, splitProposalsBlock } from "../../src/proposals.ts";
import { resolvePrompt } from "../../src/prompts.ts";
import type { SessionEvent } from "../../src/record.ts";
import { sha256 } from "../../src/requests.ts";

/** Nearest memories listed per topic. */
const NEAREST = 5;
/** Topics looked up, the session's first distinct ones. */
const TOPICS = 5;
/** A memory not recalled or read for this many days, and older than that, may be proposed for removal. */
const UNUSED_DAYS = 60;

export default function retro(qm: ExtensionApi): void {
  const cwd = qm.session.folder;
  // Read once, at start (ADR-0012): editing RETRO.md changes later sessions only.
  const prompt = resolvePrompt("RETRO.md", cwd);
  if (prompt.layer === "project") qm.useProjectFile("prompts", "RETRO.md");
  const ref = { name: "RETRO.md", source: prompt.source, hash: sha256(prompt.text) };
  const { auto, minTurns } = qm.settings.retro;
  /** `/retro` sent its turn, and the next turn's end hands over the reply. */
  let asked = false;

  /** Record the proposals a reply holds; returns the reply without its block. */
  const take = (reply: string): string => {
    const { rest, items } = splitProposalsBlock(reply);
    if (!items) {
      qm.ui.notify("the retrospective's reply held no proposals block; nothing was recorded.", "warning");
      return reply;
    }
    const { drafts, problems } = draftProposals(items, { cwd, sessionId: qm.session.id });
    for (const problem of problems) qm.ui.notify(`left out ${problem}.`, "warning");
    const recorded = qm.propose(drafts);
    qm.ui.notify(
      recorded.length === 0
        ? "the retrospective proposed nothing to remember or change."
        : `${recorded.length} Improvement Proposal${recorded.length === 1 ? "" : "s"} recorded; review them in the app's Details, Proposals.`,
    );
    return rest;
  };

  const sendEvidence = () => {
    const events = qm.record.events();
    // Integrity mode forbids automatic recall, not review of this session's outcomes.
    const memories = qm.settings.memory.integrity ? "" : nearestMemories(cwd, events);
    qm.sendMessage([memories, activityReview(events)].filter(Boolean).join("\n\n"), { deliverAs: "nextTurn" });
  };

  qm.registerCommand("retro", {
    description: "Look back on the session: propose what to remember and what to change",
    run() {
      sendEvidence();
      asked = true;
      qm.sendMessage(prompt.text, { deliverAs: "nextTurn", triggerTurn: true, prompt: ref });
      return "Running the retrospective.";
    },
  });

  qm.on("turn_end", ({ ok, interrupted }) => {
    if (!asked) return;
    asked = false;
    if (!ok || interrupted) return;
    const reply = qm.record.events().findLast((event) => event.type === "assistant_message");
    take(textOf((reply?.message as { content?: unknown } | undefined)?.content));
  });

  qm.on("session_ending", ({ reason }) => {
    if (auto !== "end" || (reason !== "user_exit" && reason !== "handoff")) return;
    const turns = qm.record.events().filter((event) => event.type === "turn_usage").length;
    if (turns < minTurns) return;
    sendEvidence();
    return { turn: prompt.text, prompt: ref, reply: take };
  });
}

/** The developer's messages in a record: the session's topics, first line shown, whole text searched. */
function topicsOf(events: readonly SessionEvent[]): string[] {
  const topics: string[] = [];
  for (const event of events) {
    if (event.type !== "user_message" || event.by !== undefined || event.writtenBy !== undefined) continue;
    const text = (typeof event.typed === "string" ? event.typed : textOf((event.message as { content?: unknown } | undefined)?.content)).trim();
    if (text && !topics.includes(text)) topics.push(text);
    if (topics.length === TOPICS) break;
  }
  return topics;
}

const lineOf = (memory: { id: string; type?: string; layer?: string; description: string }) =>
  `- ${memory.id} (${memory.type ?? "memory"}, ${memory.layer ?? "user"}): ${memory.description}`;

/**
 * The text of the message the retrospective sends first: for each topic, the
 * five nearest memories; then the memories that may be removed.
 */
export function nearestMemories(cwd: string, events: readonly SessionEvent[], now = new Date()): string {
  const sections: string[] = [];
  let index: MemoryIndex | undefined;
  try {
    index = new MemoryIndex();
    for (const topic of topicsOf(events)) {
      const matches = index.search(topic.slice(0, 2000), { cwd, kind: "memory", limit: NEAREST, now });
      const title = topic.split("\n")[0]!.slice(0, 120);
      sections.push(`Topic: ${title}\n${matches.length > 0 ? matches.map(lineOf).join("\n") : "(no memory near it)"}`);
    }
    const listed = index.listed(cwd, now).filter((doc) => doc.layer !== undefined) as (ReturnType<MemoryIndex["listed"]>[number] & { layer: "user" | "project" })[];
    const old = staleMemories(listed, hashFiles(listed), now);
    if (old.length > 0) {
      const byPath = new Map(listed.map((doc) => [doc.path, doc]));
      // At most twenty: the ones about changed files first, as they matter most.
      const lines = [...old]
        .sort((x, y) => Number(y.reasons.some((r) => r.kind === "file")) - Number(x.reasons.some((r) => r.kind === "file")))
        .slice(0, 20)
        .map((each) => `${lineOf(byPath.get(each.path)!)}: ${each.reasons.map(reasonText).join("; ")}`);
      sections.push(`Memories that may be stale, to update, supersede or leave for the developer to verify:\n${lines.join("\n")}`);
    }
    const stale = removable(cwd, index.strengths(now, UNUSED_DAYS), now);
    if (stale.length > 0) {
      sections.push(`Memories unused for ${UNUSED_DAYS} days or past their expiry, which may be removed:\n${stale.join("\n")}`);
    }
  } catch (error) {
    sections.push(`(The memory index could not be read: ${(error as Error).message})`);
  } finally {
    index?.close();
  }
  const head = "The memories nearest to this session's topics, to reconcile the retrospective's proposals with (read one whole with memory_get):";
  return [head, ...(sections.length > 0 ? sections : ["(no topics)"])].join("\n\n");
}

/** Why a memory may be stale, in words. */
export function reasonText(reason: StaleReason): string {
  if (reason.kind === "age") return `last verified ${reason.since}, ${reason.days} days ago`;
  return reason.now === null ? `${reason.file} is gone` : `${reason.file} changed since`;
}

/** The memories a session in `cwd` has that are past their expiry, or older than 60 days and unused for that long. */
function removable(cwd: string, used: Map<string, number>, now: Date): string[] {
  const today = localDay(now);
  const cutoff = localDay(new Date(now.getTime() - UNUSED_DAYS * 24 * 60 * 60 * 1000));
  const lines: string[] = [];
  for (const [dir, layer] of [[projectMemoryDir(cwd), "project"], [userMemoryDir(), "user"]] as const) {
    for (const file of memoryFilesIn(dir)) {
      const read = readMemoryFile(file.path, layer);
      if ("problem" in read) continue;
      const memory: Memory = read.memory;
      if (memory.supersededBy || memory.retired) continue;
      const made = memory.created ?? localDay(new Date(file.mtimeMs));
      if (memory.expires && memory.expires < today) lines.push(`${lineOf(memory)}: past its expiry (${memory.expires})`);
      else if (made < cutoff && !used.get(memory.id)) lines.push(`${lineOf(memory)}: unused for ${UNUSED_DAYS} days`);
    }
  }
  return lines;
}
