import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withFrontmatter } from "../src/memory/files.ts";
import { MemoryIndex } from "../src/memory/index.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Deciding Improvement Proposals (milestone five, ticket 10) through
 * `qm serve`: the pending proposals of ended sessions, and accepting (as
 * proposed, or edited), superseding and rejecting them. Each decision is a
 * `proposal_decision` in the proposing session's record, and the memory index
 * follows the files.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"];

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ memory: { recall: false } }));
  writeMemory("use-bun-1a2b3c", "Run the widget tests with bun", "project", "Use `bun test`, never `npm test`.");
  writeMemory("old-note-4d5e6f", "Release notes go in CHANGES", "reference", "CHANGES.md at the root.");
  writeFileSync(join(box.work, "AGENTS.md"), "# Agents\n\nBe brief.\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const memoryDir = () => join(box.work, ".quartermaster", "memory");
function writeMemory(id: string, description: string, type: string, body: string): void {
  mkdirSync(memoryDir(), { recursive: true });
  writeFileSync(join(memoryDir(), `${id}.md`), `---\ndescription: "${description}"\ntype: "${type}"\n---\n\n${body}\n`);
}

const PROPOSALS = [
  { action: "add", layer: "project", type: "mistake", description: "Rename widgets with the rename script", body: "Run `scripts/rename.ts`.", tags: ["widget"] },
  { action: "update", id: "use-bun-1a2b3c", body: "Use `bun test --bail`, never `npm test`." },
  { action: "supersede", id: "old-note-4d5e6f", type: "reference", description: "Release notes go in docs/CHANGES.md", body: "docs/CHANGES.md, not the root." },
  { action: "remove", id: "use-bun-1a2b3c", why: "unused for 60 days" },
  { action: "edit", path: "AGENTS.md", text: "# Agents\n\nBe brief. Use the rename script.\n" },
];

/** An ended session whose `/retro` recorded the five proposals; its id. */
async function endedWithProposals(proposals: unknown[] = PROPOSALS): Promise<string> {
  fake.script({ chunks: ["Renamed."] }, { chunks: ["```json\n" + JSON.stringify({ proposals }) + "\n```"] });
  const result = await box.run(RUN, "rename the widget\n/retro\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  return String(box.records()[0]![0]!.sessionId);
}

const decide = (id: string, proposal: string, body: unknown) =>
  core!.api(`/api/proposals/${id}/${proposal}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const decisions = (): any[] => box.records()[0]!.filter((e: SessionEvent) => e.type === "proposal_decision");
const searchIds = (query: string) => {
  const index = new MemoryIndex(box.home);
  try {
    return index.search(query, { cwd: box.work, limit: 10 }).map((match) => match.id);
  } finally {
    index.close();
  }
};

/**
 * The day a written memory was stamped approved: the core's local day, which bun test's
 * UTC clock may not share, so it is read back and checked independently.
 */
function stampOf(path: string): { approved: string } {
  const text = readFileSync(path, "utf8");
  const approved = /^approved: "(\d{4}-\d{2}-\d{2})"$/m.exec(text)?.[1];
  const verified = /^verified: "(\d{4}-\d{2}-\d{2})"$/m.exec(text)?.[1];
  expect(approved).toBeDefined();
  expect(verified).toBeUndefined();
  return { approved: approved! };
}

test("the pending proposals of ended sessions are listed; accepting writes the file, records the decision and updates the index", async () => {
  const id = await endedWithProposals();
  core = await serve(box);

  const listed = await core.json("/api/proposals");
  expect(listed.proposals.map((p: any) => [p.sessionId, p.proposal.id, p.proposal.kind])).toEqual([
    [id, "p1", "memory_add"],
    [id, "p2", "memory_update"],
    [id, "p3", "memory_supersede"],
    [id, "p4", "memory_remove"],
    [id, "p5", "file_edit"],
  ]);
  expect(listed.proposals[0]).toMatchObject({ cwd: box.work, model: "claude-sonnet-4-5" });
  const add = listed.proposals[0].proposal;
  expect(searchIds("rename script")).not.toContain(add.memoryId);

  const accepted = await decide(id, "p1", { decision: "accept" });
  expect(accepted.status).toBe(200);
  // Accepted by the developer: approved without issuing verification.
  expect(readFileSync(add.target, "utf8")).toBe(withFrontmatter(add.after, stampOf(add.target)));
  expect(decisions()).toEqual([
    expect.objectContaining({ proposalId: "p1", decision: "accepted", by: "developer", written: [{ path: add.target, hash: expect.stringMatching(/^sha256:/) }] }),
  ]);
  // The index follows the file at once, as after any write.
  expect(searchIds("rename script")).toContain(add.memoryId);

  // Decided once only.
  expect((await decide(id, "p1", { decision: "reject" })).status).toBe(409);
  expect((await core.json("/api/proposals")).proposals.map((p: any) => p.proposal.id)).toEqual(["p2", "p3", "p4", "p5"]);
});

test("superseding keeps the old file, marked supersededBy, and the index leaves it out", async () => {
  const id = await endedWithProposals();
  core = await serve(box);
  const oldPath = join(memoryDir(), "old-note-4d5e6f.md");
  const before = readFileSync(oldPath, "utf8");

  expect((await decide(id, "p3", { decision: "accept" })).status).toBe(200);

  const supersede = (box.records()[0]!.find((e) => e.type === "improvement_proposal" && e.id === "p3") as any)!;
  expect(readFileSync(supersede.target, "utf8")).toBe(withFrontmatter(supersede.after, stampOf(supersede.target)));
  // The old file stays, with its text, and says what replaced it.
  const old = readFileSync(oldPath, "utf8");
  expect(old).toBe(before.replace('type: "reference"\n', `type: "reference"\nsupersededBy: "${supersede.memoryId}"\n`));
  expect(decisions()[0].written.map((w: any) => w.path)).toEqual([supersede.target, oldPath]);
  const index = new MemoryIndex(box.home);
  try {
    expect(index.get("old-note-4d5e6f", box.work)).toMatchObject({ why: "superseded" });
    expect(index.search("release notes", { cwd: box.work }).map((m) => m.id)).toEqual([supersede.memoryId]);
  } finally {
    index.close();
  }
});

test("edit then accept writes the edited text; reject writes nothing; a stale proposal is refused", async () => {
  const id = await endedWithProposals();
  core = await serve(box);

  const edited = "# Agents\n\nBe brief. Rename with scripts/rename.ts.\n";
  expect((await decide(id, "p5", { decision: "accept", after: edited })).status).toBe(200);
  expect(readFileSync(join(box.work, "AGENTS.md"), "utf8")).toBe(edited);

  // The update changes the file the removal was proposed against: the removal is now stale.
  expect((await decide(id, "p2", { decision: "accept" })).status).toBe(200);
  const stale = await decide(id, "p4", { decision: "accept" });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as any).error).toContain("has changed since the proposal was made");
  expect(existsSync(join(memoryDir(), "use-bun-1a2b3c.md"))).toBe(true);
  expect((await decide(id, "p4", { decision: "reject" })).status).toBe(200);

  // An edit that leaves a memory file unusable is refused, and nothing is written.
  const broken = await decide(id, "p1", { decision: "accept", after: "no frontmatter" });
  expect(broken.status).toBe(400);

  expect(decisions().map((d) => [d.proposalId, d.decision, d.edited ?? false])).toEqual([
    ["p5", "accepted", true],
    ["p2", "accepted", false],
    ["p4", "rejected", false],
  ]);
  expect(decisions()[0].after).toBe(edited);
  expect(readFileSync(join(memoryDir(), "use-bun-1a2b3c.md"), "utf8")).toContain("`bun test --bail`");

  // Unknown proposals and sessions, and a decision that is neither.
  expect((await decide(id, "p9", { decision: "accept" })).status).toBe(404);
  expect((await decide("20990101-000000-abcdef", "p1", { decision: "accept" })).status).toBe(404);
  expect((await decide(id, "p1", { decision: "maybe" })).status).toBe(400);
});

const review = async (id: string, proposal: string, after?: string) => {
  const response = await core!.api(`/api/proposals/${id}/${proposal}/review`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ after }),
  });
  expect(response.status).toBe(200);
  return await response.json() as any;
};

test("one reviewed click verifies the edited revision; approval alone does not enter the next request", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ memory: { integrity: true, recall: true } }));
  const id = await endedWithProposals();
  core = await serve(box);
  const [add, update] = (await core.json("/api/proposals")).proposals.map((p: any) => p.proposal);
  const first = await review(id, "p1");
  expect(first.token).toMatch(/^sha256:/);
  const after = withFrontmatter(add.after, { pinned: true }).replace("rename.ts", "rename-reviewed.ts");
  expect((await decide(id, "p1", { decision: "accept", after, verificationToken: first.token })).status).toBe(409);
  expect((await decide(id, "p1", { decision: "reject", verificationToken: first.token })).status).toBe(400);
  expect((await decide(id, "p5", { decision: "accept", verificationToken: first.token })).status).toBe(400);
  expect(existsSync(add.target)).toBe(false);
  const edited = await review(id, "p1", after);
  expect(edited.token).toBeTruthy();
  const accept = { decision: "accept", after, verificationToken: edited.token };
  expect((await decide(id, "p1", accept)).status).toBe(200);
  expect((await decide(id, "p1", accept)).status).toBe(409);
  expect(decisions()[0].verification).toBe("verified");
  const forged = withFrontmatter(update.after, { pinned: true, verified: "2026-12-10" });
  expect((await decide(id, "p2", { decision: "accept", after: forged })).status).toBe(200);
  expect(readFileSync(update.target, "utf8")).not.toContain("verified:");
  const request = async () => {
    fake.script({ chunks: ["Done."] });
    expect((await box.run(RUN, "Rename widgets using bun test\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
    return JSON.stringify(fake.requests.at(-1)!.json);
  };
  const sent = await request();
  expect(sent).toContain("rename-reviewed.ts");
  expect(sent).not.toContain(update.memoryId);
  writeFileSync(add.target, readFileSync(add.target, "utf8").replace("rename-reviewed", "rename-modified"));
  expect(await request()).not.toContain(add.memoryId);
});

test("review rechecks file evidence and expiry before issuing a receipt", async () => {
  const id = await endedWithProposals([{ ...PROPOSALS[0], files: ["AGENTS.md"] }]);
  core = await serve(box);
  const proposal = (await core.json("/api/proposals")).proposals[0].proposal;
  const first = await review(id, "p1");
  expect(first.files).toEqual([{ path: "AGENTS.md", matches: true }]);
  expect(first.token).toBeTruthy();
  expect((await review(id, "p1", withFrontmatter(proposal.after, { expires: "2001-01-01" }))).token).toBeUndefined();
  writeFileSync(join(box.work, "AGENTS.md"), "Changed");
  expect((await decide(id, "p1", { decision: "accept", verificationToken: first.token })).status).toBe(409);
  expect((await review(id, "p1")).token).toBeUndefined();
  expect(existsSync(proposal.target)).toBe(false);
});

test("incoming conflicts block verification; a receipt failure is a reported save, not a retryable decision", async () => {
  const id = await endedWithProposals();
  core = await serve(box);
  const [add] = (await core.json("/api/proposals")).proposals;
  const first = await review(id, "p1");
  writeMemory("other-111111", "Other rule", "reference", "Another rule");
  const path = join(memoryDir(), "other-111111.md");
  writeFileSync(path, withFrontmatter(readFileSync(path, "utf8"), { conflict: { with: add.proposal.memoryId, why: "disagrees" } }));
  expect((await review(id, "p1")).token).toBeUndefined();
  expect((await decide(id, "p1", { decision: "accept", verificationToken: first.token })).status).toBe(409);
  const token = (await review(id, "p3")).token;
  expect(token).toBeTruthy();
  writeFileSync(join(box.home, "memory-integrity"), "block receipt directory");
  const decision = { decision: "accept", verificationToken: token };
  expect((await decide(id, "p3", decision)).status).toBe(200);
  expect(decisions()[0].verification).toBe("failed");
  expect((await decide(id, "p3", decision)).status).toBe(409);
});
