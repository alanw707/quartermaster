import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { filesField, localDay, MEMORY_TYPES, memoryId, parseMemory, projectMemoryDir, readMemoryFile, userMemoryDir, withFrontmatter, type MemoryFileRef, type MemoryLayer, type MemoryType } from "./memory/files.ts";
import { canVerify, reviewMemory } from "./proposal-review.ts";
import { recordVerification } from "./memory/integrity.ts";
import { MemoryIndex } from "./memory/index.ts";
import { qmHome, sessionsDir } from "./paths.ts";
import { projectPromptsDir, userPromptsDir } from "./prompts.ts";
import { lastEnd, readEvents, readRecordAsync, SessionRecord, type SessionEvent } from "./record.ts";
import { appendedHas, type TailMark } from "./record-tail.ts";
import { sha256 } from "./requests.ts";
import { recordPaths } from "./sessions.ts";
import { skillRoots, SKILL_FILE } from "./skills.ts";

/**
 * Improvement Proposals (milestone five, ticket 10; ADR-0015): what a
 * Retrospective proposes to remember or change, recorded in the proposing
 * session's record and applied only once the developer accepts it.
 *
 * In the record:
 *
 *   improvement_proposal { id, by, kind, target, before?, after, memoryId?, supersedes?, why? }
 *     `id` is `p1`, `p2`, ... within the session; `by` the extension that proposed it;
 *     `kind` one of PROPOSAL_KINDS; `target` the absolute path of the file it writes;
 *     `before` that file's text when proposed (absent for a new file; for a supersede, the
 *     old memory's text, so the diff reads old to new); `after` the file's whole new text
 *     (empty for a removal, which deletes the file); `supersedes { id, path }` the memory
 *     a supersede replaces, whose file is kept and marked `supersededBy`.
 *     `memory_conflict` (milestone thirteen, ticket 02) adds a `conflict` field to the memory
 *     `target`: it disagrees with another memory, or with what this session did. Accepting it
 *     flags the memory (and the other one) for the developer to resolve; nothing is removed.
 *
 *   proposal_decision { proposalId, decision: "accepted" | "rejected", by: "developer" | "autoApply",
 *                       edited?: true, after?, written?: { path, hash | null }[] }
 *     appended to the same record, after the session ended (or, with `retro.autoApply`, by the
 *     session itself as each proposal is recorded). An edited acceptance keeps the text written
 *     in `after`. `written` names each file changed and its new hash; null for a file removed.
 *
 * Accepting writes the file and brings the memory index up to date, as a memory written by
 * hand would be on the next session's start. A memory the developer accepts (added, updated or
 * superseding) is approved; only explicit verification issues a local receipt; one applied by `retro.autoApply`
 * is not, and is recalled marked "unapproved".
 */

export const PROPOSAL_KINDS = ["memory_add", "memory_update", "memory_supersede", "memory_remove", "memory_conflict", "file_edit"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** A proposal before it is recorded: what an extension hands the session to record. */
export type ProposalDraft = {
  kind: ProposalKind;
  target: string;
  before?: string;
  after: string;
  memoryId?: string;
  supersedes?: { id: string; path: string };
  why?: string;
};

/** A recorded proposal. */
export type Proposal = ProposalDraft & { id: string; by: string };

export type Decision = "accepted" | "rejected";
export type DecidedBy = "developer" | "autoApply";

/** A proposal the session's record holds, as the record event reads. */
export function proposalOf(event: SessionEvent): Proposal | undefined {
  if (event.type !== "improvement_proposal") return undefined;
  const { seq: _s, time: _t, type: _y, ...fields } = event;
  return fields as unknown as Proposal;
}

// ------------------------------------------------------------- the reply

/** A fenced json block, its whole text and its body. */
const FENCE = /```json[ \t]*\r?\n([\s\S]*?)\r?\n?```/g;

/**
 * Take the proposals block out of a reply: the last fenced json block whose
 * object has a `proposals` list. `rest` is the reply without it, trimmed;
 * `items` undefined when there is no such block.
 */
export function splitProposalsBlock(reply: string): { rest: string; items?: unknown[] } {
  const blocks = [...reply.matchAll(FENCE)];
  for (const block of blocks.reverse()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block[1]!);
    } catch {
      continue;
    }
    const items = (parsed as { proposals?: unknown } | null)?.proposals;
    if (!Array.isArray(items)) continue;
    const rest = (reply.slice(0, block.index) + reply.slice(block.index! + block[0].length)).trim();
    return { rest, items };
  }
  return { rest: reply.trim() };
}

/** What a session's proposals are made against: its folder, its id, and the day. */
export type ProposalContext = { cwd: string; sessionId: string; today?: string };

/** The frontmatter fields a memory file is written with, in this order. */
type MemoryFields = {
  description: string;
  type: MemoryType;
  pinned?: boolean;
  tags?: string[];
  created?: string;
  expires?: string;
  supersededBy?: string;
  /** The sessions it came from. */
  source?: string[];
  /** The files it is about, with their hashes. */
  files?: MemoryFileRef[];
};

/** A memory file's text: frontmatter as YAML (each text quoted as JSON is, which YAML reads the same), then the body. */
export function memoryFileText(fields: MemoryFields, body: string): string {
  const q = (text: string) => JSON.stringify(text);
  const lines = [`description: ${q(fields.description)}`, `type: ${q(fields.type)}`];
  if (fields.pinned) lines.push("pinned: true");
  if (fields.tags && fields.tags.length > 0) lines.push(`tags: [${fields.tags.map(q).join(", ")}]`);
  for (const key of ["created", "expires", "supersededBy"] as const) {
    if (fields[key]) lines.push(`${key}: ${q(fields[key]!)}`);
  }
  if (fields.source && fields.source.length > 0) lines.push(`source: [${fields.source.map(q).join(", ")}]`);
  const files = filesField(fields.files ?? []);
  if (files) lines.push(`files: ${JSON.stringify(files)}`);
  return `---\n${lines.join("\n")}\n---\n\n${body.trim()}\n`;
}

/** The file of memory `id` a session in `cwd` sees: the project's first, then the user's. */
function memoryFile(id: string, cwd: string): { path: string; layer: MemoryLayer } | undefined {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return undefined;
  for (const [dir, layer] of [[projectMemoryDir(cwd), "project"], [userMemoryDir(), "user"]] as const) {
    const path = join(dir, `${id}.md`);
    if (existsSync(path)) return { path, layer };
  }
  return undefined;
}

const isInside = (path: string, folder: string) => {
  const rel = relative(resolve(folder), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !rel.includes(`..${sep}`) && !/^[A-Za-z]:/.test(rel);
};

/** Whether a file is one a proposal may edit: an AGENTS.md (the project's or the user's), a prompt file, or a skill's SKILL.md. */
export function editableFile(path: string, cwd: string): boolean {
  const name = basename(path);
  if (name === "AGENTS.md") return isInside(path, cwd) || resolve(dirname(path)).toLowerCase() === resolve(qmHome()).toLowerCase();
  if (name.toLowerCase().endsWith(".md") && (isInside(path, projectPromptsDir(cwd)) || isInside(path, userPromptsDir()))) return true;
  return name === SKILL_FILE && skillRoots(cwd).some((root) => isInside(path, root.path));
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/**
 * The files a proposed memory is about, each hashed as it is now: the paths
 * given (relative to the session's folder), written relative to the project
 * for a project memory and absolute for the user's. Undefined when none were given.
 */
function proposedFiles(value: unknown, cwd: string, layer: MemoryLayer): MemoryFileRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const files: MemoryFileRef[] = [];
  for (const given of value) {
    if (typeof given !== "string" || !given.trim()) continue;
    const absolute = resolve(cwd, given.trim());
    const path = layer === "project" && isInside(absolute, cwd) ? relative(cwd, absolute).replace(/\\/g, "/") : absolute;
    if (files.some((file) => file.path === path)) continue;
    const hash = existsSync(absolute) ? sha256(readFileSync(absolute)) : undefined;
    files.push(hash ? { path, hash } : { path });
  }
  return files;
}

/**
 * Proposals from the items of a proposals block, each checked against the
 * files as they are: an item that cannot be made into a proposal is left out,
 * and `problems` says why.
 */
export function draftProposals(items: readonly unknown[], context: ProposalContext): { drafts: ProposalDraft[]; problems: string[] } {
  const { cwd, sessionId } = context;
  const today = context.today ?? localDay();
  const drafts: ProposalDraft[] = [];
  const problems: string[] = [];
  const why = (item: Record<string, unknown>) => (text(item.why) ? { why: text(item.why)! } : {});
  for (const [i, raw] of items.entries()) {
    const n = `proposal ${i + 1}`;
    if (typeof raw !== "object" || raw === null) {
      problems.push(`${n} is not an object`);
      continue;
    }
    const item = raw as Record<string, unknown>;
    const fresh = (layer: MemoryLayer): { fields: MemoryFields; body: string } | string => {
      const description = text(item.description);
      const body = text(item.body);
      const type = item.type;
      if (!description || !body) return "has no description and body";
      if (typeof type !== "string" || !(MEMORY_TYPES as readonly string[]).includes(type)) return `has a type that is not one of ${MEMORY_TYPES.join(", ")}`;
      const tags = Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "") : [];
      const expires = typeof item.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.expires) ? { expires: item.expires } : {};
      const files = proposedFiles(item.files, cwd, layer) ?? [];
      return { fields: { description, type: type as MemoryType, tags, created: today, ...expires, source: [sessionId], files }, body };
    };
    const existing = () => {
      const id = text(item.id);
      const found = id ? memoryFile(id, cwd) : undefined;
      if (!id || !found) return `names no memory a session here has${id ? ` ("${id}")` : ""}`;
      const read = readMemoryFile(found.path, found.layer);
      if ("problem" in read) return `names a memory whose file ${read.problem}`;
      if ((item.action === "update" || item.action === "supersede") && (read.memory.retired || read.memory.supersededBy)) return "names an inactive memory";
      return { id, path: found.path, memory: read.memory, text: readFileSync(found.path, "utf8") };
    };

    switch (item.action) {
      case "add": {
        const layer: MemoryLayer = item.layer === "user" ? "user" : "project";
        const made = fresh(layer);
        if (typeof made === "string") {
          problems.push(`${n} (add) ${made}`);
          break;
        }
        const id = memoryId(made.fields.description);
        const target = join(layer === "user" ? userMemoryDir() : projectMemoryDir(cwd), `${id}.md`);
        if (existsSync(target)) {
          problems.push(`${n} (add) would write ${target}, which exists`);
          break;
        }
        const after = memoryFileText(made.fields, made.body);
        if (!drafts.some(draft => draft.target === target && draft.after === after)) {
          drafts.push({ kind: "memory_add", target, after, memoryId: id, ...why(item) });
        }
        break;
      }
      case "update": {
        const old = existing();
        const body = text(item.body);
        if (typeof old === "string" || !body) {
          problems.push(`${n} (update) ${typeof old === "string" ? old : "has no body"}`);
          break;
        }
        const { memory } = old;
        const fields: MemoryFields = {
          description: text(item.description) ?? memory.description,
          type: memory.type,
          pinned: memory.pinned,
          tags: memory.tags,
          ...(memory.created ? { created: memory.created } : {}),
          expires: typeof item.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.expires) ? item.expires : memory.expires,
          source: memory.source.includes(sessionId) ? memory.source : [...memory.source, sessionId],
          files: proposedFiles(item.files, cwd, memory.layer) ?? memory.files,
        };
        // Repeating an existing lesson should not create work or invalidate its receipt.
        if (memory.body === body && fields.description === memory.description && fields.expires === memory.expires &&
            JSON.stringify(fields.files) === JSON.stringify(memory.files)) break;
        const after = withFrontmatter(memoryFileText(fields, body), { conflict: memory.conflict });
        drafts.push({ kind: "memory_update", target: old.path, before: old.text, after, memoryId: old.id, ...why(item) });
        break;
      }
      case "supersede": {
        const old = existing();
        if (typeof old === "string") {
          problems.push(`${n} (supersede) ${old}`);
          break;
        }
        const made = fresh(old.memory.layer);
        if (typeof made === "string") {
          problems.push(`${n} (supersede) ${made}`);
          break;
        }
        const id = memoryId(made.fields.description);
        const target = join(dirname(old.path), `${id}.md`);
        if (existsSync(target)) {
          problems.push(`${n} (supersede) would write ${target}, which exists`);
          break;
        }
        drafts.push({
          kind: "memory_supersede",
          target,
          before: old.text,
          after: memoryFileText(made.fields, made.body),
          memoryId: id,
          supersedes: { id: old.id, path: old.path },
          ...why(item),
        });
        break;
      }
      case "remove": {
        const old = existing();
        if (typeof old === "string") {
          problems.push(`${n} (remove) ${old}`);
          break;
        }
        drafts.push({ kind: "memory_remove", target: old.path, before: old.text, after: "", memoryId: old.id, ...why(item) });
        break;
      }
      case "conflict": {
        const old = existing();
        const reason = text(item.why);
        if (typeof old === "string" || !reason) {
          problems.push(`${n} (conflict) ${typeof old === "string" ? old : "has no why"}`);
          break;
        }
        const other = text(item.with);
        if (other !== undefined && (other === old.id || !memoryFile(other, cwd))) {
          problems.push(`${n} (conflict) names no other memory a session here has ("${other}")`);
          break;
        }
        const conflict = { ...(other ? { with: other } : {}), session: sessionId, why: reason, found: today };
        drafts.push({ kind: "memory_conflict", target: old.path, before: old.text, after: withFrontmatter(old.text, { conflict }), memoryId: old.id, why: reason });
        break;
      }
      case "edit": {
        const path = text(item.path);
        const after = typeof item.text === "string" && item.text.trim() ? item.text : undefined;
        if (!path || !after) {
          problems.push(`${n} (edit) has no path and text`);
          break;
        }
        const target = resolve(cwd, path);
        if (!editableFile(target, cwd)) {
          problems.push(`${n} (edit) names ${path}, which is not an AGENTS.md, a prompt file or a skill`);
          break;
        }
        const before = existsSync(target) ? { before: readFileSync(target, "utf8") } : {};
        drafts.push({ kind: "file_edit", target, ...before, after: after.endsWith("\n") ? after : `${after}\n`, ...why(item) });
        break;
      }
      default:
        problems.push(`${n} has an action that is not add, update, supersede, remove, conflict or edit`);
    }
  }
  return { drafts, problems };
}

// ------------------------------------------------------------- deciding

/** A proposal cannot be decided as asked: it is not there (404), already decided or stale (409), or edited into an unusable file (400). */
export class ProposalError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const hashOf = (content: string) => sha256(content);

/** A file's text, or undefined when it does not exist. */
function current(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** A memory file's text with `supersededBy: <id>` added at the end of its frontmatter, the rest as written. */
function markedSuperseded(textOf: string, by: string): string {
  const match = /^(﻿?---\r?\n[\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(textOf);
  if (!match) throw new ProposalError(409, "the memory it supersedes has no frontmatter any more");
  return `${match[1]}\nsupersededBy: ${JSON.stringify(by)}${match[2]}${textOf.slice(match[0].length)}`;
}

/**
 * Apply a proposal: write its file (with `after`, the developer's edit, in
 * place of the proposed text). Refuses (409) when the files are no longer as
 * proposed. Returns each file written and its hash, null for one removed.
 */
export function applyProposal(proposal: Proposal, edited?: string, options: { approvedOn?: string; verify?: boolean } = {}): { path: string; hash: string | null }[] {
  const given = edited ?? proposal.after;
  const stamped = canVerify(proposal);
  const isMemory = proposal.kind !== "file_edit";
  if (isMemory && proposal.kind !== "memory_remove") {
    const parsed = parseMemory(given, { path: proposal.target, layer: "project" });
    if ("problem" in parsed) throw new ProposalError(400, `the memory file would not be usable: it ${parsed.problem}`);
  }
  const after = stamped ? withFrontmatter(given, { approved: options.approvedOn, verified: options.verify ? options.approvedOn : undefined }) : given;
  if (stamped) {
    const where = { path: proposal.target, layer: "project" } as const;
    const parsed = parseMemory(after, where);
    if ("problem" in parsed || parsed.memory.verified !== (options.verify ? options.approvedOn : undefined) || parsed.memory.approved !== options.approvedOn) {
      throw new ProposalError(400, "Invalid approval or verification metadata");
    }
    if (proposal.before && (proposal.kind === "memory_update" || proposal.kind === "memory_supersede")) {
      const old = parseMemory(proposal.before, where);
      if ("memory" in old && (old.memory.retired || old.memory.supersededBy)) throw new ProposalError(409, "This memory is no longer active.");
      if ("memory" in old && old.memory.conflict && JSON.stringify(old.memory.conflict) !== JSON.stringify(parsed.memory.conflict)) {
        throw new ProposalError(409, "Resolve this conflict in Memory first.");
      }
    }
  }
  const now = current(proposal.target);
  if (proposal.kind === "memory_add" || proposal.kind === "memory_supersede") {
    if (now !== undefined) throw new ProposalError(409, `${proposal.target} exists already; it was written after the proposal was made`);
  } else if (now !== proposal.before) {
    throw new ProposalError(409, `${proposal.target} has changed since the proposal was made`);
  }
  const written: { path: string; hash: string | null }[] = [];
  if (proposal.kind === "memory_supersede" && proposal.supersedes) {
    const old = current(proposal.supersedes.path);
    if (old !== proposal.before) throw new ProposalError(409, `${proposal.supersedes.path} has changed since the proposal was made`);
    const marked = markedSuperseded(old!, proposal.memoryId!);
    mkdirSync(dirname(proposal.target), { recursive: true });
    writeFileSync(proposal.target, after, { flag: "wx" });
    writeFileSync(proposal.supersedes.path, marked);
    written.push({ path: proposal.target, hash: hashOf(after) }, { path: proposal.supersedes.path, hash: hashOf(marked) });
  } else if (proposal.kind === "memory_remove") {
    rmSync(proposal.target);
    written.push({ path: proposal.target, hash: null });
  } else {
    mkdirSync(dirname(proposal.target), { recursive: true });
    writeFileSync(proposal.target, after, { flag: proposal.kind === "memory_add" ? "wx" : "w" });
    written.push({ path: proposal.target, hash: hashOf(after) });
  }
  return written;
}

/** The fields of a `proposal_decision`. */
export function decisionFields(proposal: Proposal, decision: Decision, by: DecidedBy, edited?: string, written?: { path: string; hash: string | null }[]) {
  return {
    proposalId: proposal.id,
    decision,
    by,
    ...(edited !== undefined && edited !== proposal.after ? { edited: true, after: edited } : {}),
    ...(written ? { written } : {}),
  };
}

/** Bring the memory index up to date for `cwd` after a write, as ticket 09's writers do. A failure leaves the next session's start to do it. */
export function refreshIndex(cwd: string): void {
  try {
    const index = new MemoryIndex();
    try {
      index.refresh(cwd);
    } finally {
      index.close();
    }
  } catch {
    // The files are the truth; the index catches up when it is next opened.
  }
}

/** A proposal waiting for a decision, with the ended session that made it. */
export type PendingProposal = { sessionId: string; cwd: string; model: string; endedAt: string; proposal: Proposal };

/** The proposals in a record that have no decision. */
export function undecided(events: readonly SessionEvent[]): Proposal[] {
  const decided = new Set(events.filter((event) => event.type === "proposal_decision").map((event) => event.proposalId));
  return events.flatMap((event) => {
    const proposal = proposalOf(event);
    return proposal && !decided.has(proposal.id) ? [proposal] : [];
  });
}

/** The proposals of one ended session waiting for a decision, from its events. */
function pendingIn(events: readonly SessionEvent[]): PendingProposal[] {
  const end = lastEnd(events);
  const start = events.find((event) => event.type === "session_start");
  if (!end || !start) return [];
  return undecided(events).map((proposal) => ({ sessionId: String(start.sessionId), cwd: String(start.cwd), model: String(start.model), endedAt: end.time, proposal }));
}

/**
 * What is known of each record, by its size and modification time when it was
 * looked at: how far it has been searched, whether it holds a proposal at all,
 * and, once read, its pending proposals. Records are append-only, so a record
 * that grew is searched only in what was appended.
 */
type Scanned = { size: number; mtimeMs: number; mark: TailMark; proposes: boolean; pending?: PendingProposal[] };
const scanned = new Map<string, Scanned>();
const PROPOSAL = '"improvement_proposal"';

/**
 * Every proposal waiting for a decision, across the sessions that have ended, newest session first.
 * Most records hold no proposal: those are never parsed, and once searched, only their new bytes are.
 */
export async function pendingProposals(): Promise<PendingProposal[]> {
  const pending: PendingProposal[] = [];
  const paths = recordPaths();
  const current = new Set(paths);
  for (const path of scanned.keys()) if (!current.has(path)) scanned.delete(path);
  for (const path of paths) {
    try {
      const { size, mtimeMs } = statSync(path);
      let known = scanned.get(path);
      if (!known || known.size !== size || known.mtimeMs !== mtimeMs) {
        const { found, mark, reset } = await appendedHas(path, known?.mark, size, PROPOSAL);
        known = { size, mtimeMs, mark, proposes: found || (!reset && known!.proposes) };
        scanned.set(path, known);
      }
      if (!known.proposes) continue;
      known.pending ??= pendingIn(await readRecordAsync(path, (text) => console.error(text)));
      pending.push(...known.pending);
    } catch {
      scanned.delete(path);
    }
  }
  return pending;
}

/**
 * The developer's decision on a proposal of an ended session: accepting
 * writes its file (or `edited`, their text) and updates the index; either way
 * a `proposal_decision` is appended to the session's record. Throws a
 * `ProposalError` for a session or proposal not found (404), a session still
 * running, a proposal already decided or files changed since (409), or an
 * edit that makes an unusable memory file (400).
 */
function pendingDecision(sessionId: string, proposalId: string) {
  const path = join(sessionsDir(), `${sessionId}.jsonl`);
  if (!/^[A-Za-z0-9-]+$/.test(sessionId) || !existsSync(path)) throw new ProposalError(404, `no session ${sessionId}`);
  const events = readEvents(path);
  const proposal = events.map(proposalOf).find((each) => each?.id === proposalId);
  if (!proposal) throw new ProposalError(404, `session ${sessionId} has no proposal ${proposalId}`);
  if (!lastEnd(events)) throw new ProposalError(409, `session ${sessionId} is running; its proposals are decided once it has ended`);
  if (events.some((event) => event.type === "proposal_decision" && event.proposalId === proposalId)) {
    throw new ProposalError(409, `proposal ${proposalId} of session ${sessionId} has been decided already`);
  }
  const cwd = events.find(each => each.type === "session_start")?.cwd;
  if (typeof cwd !== "string") throw new ProposalError(409, "Session folder unavailable");
  return { events, proposal, cwd };
}

export function reviewProposal(sessionId: string, proposalId: string, edited?: string) {
  const { proposal, cwd } = pendingDecision(sessionId, proposalId);
  if (!canVerify(proposal)) throw new ProposalError(400, "Only memory additions, updates and replacements can be verified");
  return reviewMemory(proposal, cwd, edited);
}

export function decideProposal(sessionId: string, proposalId: string, decision: Decision, edited?: string, token?: string): SessionEvent {
  const { events, proposal, cwd } = pendingDecision(sessionId, proposalId);
  const verify = token !== undefined;
  const approvedOn = localDay();
  if (verify) {
    if (!canVerify(proposal) || decision !== "accepted") throw new ProposalError(400, "Not a verifiable acceptance");
    if (reviewMemory(proposal, cwd, edited).token !== token) throw new ProposalError(409, "Review changed. Check the memory and its evidence again.");
  }
  const written = decision === "accepted" ? applyProposal(proposal, edited, { approvedOn, verify }) : undefined;
  let verification: "verified" | "failed" | undefined;
  if (verify && written?.[0]?.hash) {
    try {
      recordVerification(proposal.target, written[0].hash);
      verification = "verified";
    } catch { verification = "failed"; }
  }
  const record = new SessionRecord(sessionId, events.at(-1)!.seq + 1);
  const event = record.append("proposal_decision", {
    ...decisionFields(proposal, decision, "developer", decision === "accepted" ? edited : undefined, written),
    ...(verification ? { verification } : {}),
  });
  if (written && proposal.kind !== "file_edit" && typeof cwd === "string") refreshIndex(cwd);
  return event;
}
