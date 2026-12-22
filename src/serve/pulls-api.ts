import { isAbsolute, relative, resolve } from "node:path";
import { changesOf } from "../checkpoints/restore.ts";
import { failuresMessage, findPull, openPull, pullContents, PullFailed, pullPlace, updatePull, waiting, type Pull, type PullFile, type PullPlace } from "../pull-request.ts";
import type { SessionEvent } from "../record.ts";
import { isInside, shortIdOf } from "../workspace.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * The pull request of the branch a session works on (ADR-0036).
 *
 *   GET  /api/sessions/:id/pull            { github, pull?, waiting? }: `github` false where the folder has no
 *                                          GitHub remote; `waiting` how many of the session's files and
 *                                          commits an open one lacks. For the footer: GitHub is asked only once the branch was pushed.
 *   GET  /api/sessions/:id/pull/contents   what could go in it (`PullForm`): the files not committed, with those
 *                                          this session changed marked and first, and a title and text to start from.
 *   POST /api/sessions/:id/pull            { title, body, files, draft } → 201 { pull }: commit, push and open it.
 *   POST /api/sessions/:id/pull/push       { message, files } → { pull }: commit to the open one and push.
 *   POST /api/sessions/:id/pull/failures   { text }: a message asking for its failed checks to be fixed. Nothing is sent.
 *
 * Refused with 409 while a turn runs in the checkout, when Git or GitHub refuses, or without a usable `gh`.
 */
export type PullView = { github: boolean; pull?: Pull; waiting?: { files: number; commits: number } };
export type PullForm = { base: string; target: string; makes: boolean; commits: number; title: string; body: string; files: (PullFile & { mine: boolean })[]; more: number };

/** A list longer than this is not one to choose from by hand. */
const FILES_SHOWN = 300;

export function addPullRoutes(router: Router, live: LiveSessions): void {
  const open = async (id: string) => {
    const record = await openRecord(id, live, "history");
    const cwd = String(record.events.find((event) => event.type === "session_start")?.cwd ?? "");
    return { ...record, cwd, place: cwd ? await pullPlace(cwd) : undefined };
  };
  const placed = async (id: string) => {
    const opened = await open(id);
    if (!opened.place) throw new ApiError(409, "This folder has no GitHub repository to open a pull request in.");
    return { ...opened, place: opened.place };
  };
  /** One change to a checkout at a time, and none under a running turn: the commit would hold half of its work. */
  const writing = new Set<string>();
  const alone = async <T>(place: PullPlace, work: () => Promise<T>): Promise<T> => {
    if (live.list().some((session) => session.busy && isInside(session.cwd, place.root))) throw new ApiError(409, "A turn is running in this folder. Try again when it ends.");
    if (writing.has(place.root)) throw new ApiError(409, "This folder is already being committed and pushed.");
    writing.add(place.root);
    try {
      return await work();
    } finally {
      writing.delete(place.root);
    }
  };
  /** A refusal by Git or GitHub, in its own words. */
  const told = async (work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof PullFailed) throw new ApiError(409, error.message);
      throw error;
    }
  };

  router.get("/api/sessions/:id/pull", ({ params }) => told(async () => {
    const { place, cwd, events } = await open(params.id!);
    if (!place) return json({ github: false } satisfies PullView);
    const pull = await findPull(place);
    if (pull?.state !== "open") return json({ github: true, ...(pull ? { pull } : {}) } satisfies PullView);
    const left = await waiting(place, pull.base);
    const mine = changedHere(events, cwd, place.root);
    return json({ github: true, pull, waiting: { files: left.files.filter((file) => mine.has(key(file.path))).length, commits: left.unpushed } } satisfies PullView);
  }));

  router.get("/api/sessions/:id/pull/contents", ({ params }) => told(async () => {
    const { place, cwd, events, session } = await placed(params.id!);
    const { files, lastSubject, base, target, makes, commits } = await pullContents(place, `qm/${shortIdOf(session.id)}`);
    const mine = changedHere(events, cwd, place.root);
    const marked = files.map((file) => ({ ...file, mine: mine.has(key(file.path)) })).sort((a, b) => Number(b.mine) - Number(a.mine));
    const title = (!files.length && lastSubject) || session.title || lastSubject || "";
    return json({
      base, target, makes, commits, title: oneLine(title), body: lastReply(events),
      files: marked.slice(0, FILES_SHOWN), more: Math.max(0, marked.length - FILES_SHOWN),
    } satisfies PullForm);
  }));

  router.post("/api/sessions/:id/pull", ({ params, request }) => told(async () => {
    const { place, session } = await placed(params.id!);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const title = titleIn(body.title);
    const pull = await alone(place, () => openPull(place, `qm/${shortIdOf(session.id)}`, {
      title, body: typeof body.body === "string" ? body.body.slice(0, 60_000) : "", files: filesIn(body.files), draft: body.draft === true,
    }));
    return json({ pull }, 201);
  }));

  router.post("/api/sessions/:id/pull/push", ({ params, request }) => told(async () => {
    const { place } = await placed(params.id!);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const files = filesIn(body.files);
    const message = files.length ? titleIn(body.message) : "";
    if ((await findPull(place))?.state !== "open") throw new ApiError(409, "This branch has no open pull request.");
    await alone(place, () => updatePull(place, message, files));
    return json({ pull: await findPull(place) });
  }));

  router.post("/api/sessions/:id/pull/failures", ({ params }) => told(async () => {
    const { place } = await placed(params.id!);
    const pull = await findPull(place);
    if (!pull) throw new ApiError(409, "This branch has no pull request.");
    return json({ text: await failuresMessage(place, pull) });
  }));
}

/** A path as compared: Git's has forward slashes, a session's this system's; case does not matter on Windows. */
const key = (path: string) => (process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path);

/** The files the session changed, as `key` gives them, from the checkout's top folder. */
const changedHere = (events: readonly SessionEvent[], cwd: string, root: string) =>
  new Set(changesOf(events).map((change) => key(relative(root, isAbsolute(change.path) ? change.path : resolve(cwd, change.path)))));

function oneLine(text: string): string {
  const line = text.trim().split(/\r?\n/)[0]!.trim();
  return line.length <= 72 ? line : `${line.slice(0, 71).trimEnd()}…`;
}

function titleIn(value: unknown): string {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title || title.length > 250 || /[\r\n\0]/.test(title)) throw new ApiError(400, "Give it a title of one line.");
  return title;
}

function filesIn(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((path) => typeof path === "string" && path && !path.includes("\0"))) throw new ApiError(400, "files is a list of paths");
  return value as string[];
}

/** The session's last reply: usually its own account of the work. */
function lastReply(events: readonly SessionEvent[]): string {
  const said = events.findLast((event) => event.type === "assistant_message" && textIn(event.message).trim());
  return said ? textIn(said.message).trim().slice(0, 10_000) : "";
}

const textIn = (message: unknown): string => {
  const content = (message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? content.flatMap((block: any) => (block?.type === "text" ? [String(block.text)] : [])).join("\n") : "";
};
