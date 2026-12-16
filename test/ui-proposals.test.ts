import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withFrontmatter } from "../src/memory/files.ts";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The drawer's Proposals tab (milestone five, ticket 10), in the installed
 * Edge through Playwright against the real `qm serve`: an ended session's
 * Improvement Proposals, each with its diff; Accept, Edit then accept, and
 * Reject, each recorded in that session's record.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"];

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ memory: { recall: false } }));
  const memories = join(box.work, ".quartermaster", "memory");
  mkdirSync(memories, { recursive: true });
  writeFileSync(join(memories, "use-bun-1a2b3c.md"), '---\ndescription: "Run the widget tests with bun"\ntype: "project"\n---\n\nUse `bun test`.\n');
  writeFileSync(join(box.work, "AGENTS.md"), "# Agents\n\nBe brief.\n");
  page = await browser.newPage();
});

afterEach(async () => {
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const PROPOSALS = [
  { action: "add", layer: "project", type: "mistake", description: "Rename widgets with the rename script", body: "Run `scripts/rename.ts`." },
  { action: "update", id: "use-bun-1a2b3c", body: "Use `bun test --bail`.", why: "the flag saves time" },
  { action: "edit", path: "AGENTS.md", text: "# Agents\n\nBe brief. Use the rename script.\n" },
];

test("the Proposals tab lists an ended session's proposals with their diffs; Accept, Edit then accept and Reject are each recorded", async () => {
  fake.script({ chunks: ["Renamed."] }, { chunks: ["```json\n" + JSON.stringify({ proposals: PROPOSALS }) + "\n```"] });
  expect((await box.run(RUN, "rename the widget\n/retro\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
  const record = () => box.records()[0]!;
  const ofType = (type: string) => record().filter((e) => e.type === type) as any[];
  const [add] = ofType("improvement_proposal");

  core = await serve(box);
  await page.goto(core.open);
  // With no session open, the drawer opens on Proposals, which lists every ended session's proposals; no heading repeats the tab.
  await page.getByRole("button", { name: "Tools panel" }).click();
  const drawer = page.locator("#drawer");
  await drawer.locator("#analysis-view:has(option[value=proposals]:checked)").waitFor();
  const proposals = drawer.locator("#proposals");
  await proposals.getByText("From every ended session, not only the one shown.").waitFor();
  expect(await proposals.getByRole("heading").count()).toBe(0);
  const items = proposals.locator("li.proposal");
  await countIs(items, 3);

  // Each shows what it does, its file, why, and a diff of the change.
  const update = proposals.getByRole("listitem", { name: "Update memory use-bun-1a2b3c" });
  expect(await update.textContent()).toContain("the flag saves time");
  expect(await update.locator("table.diff tr.del").textContent()).toContain("Use `bun test`.");
  // The update also adds this session to the memory's sources (milestone thirteen).
  expect((await update.locator("table.diff tr.add").allTextContents()).join("\n")).toContain("Use `bun test --bail`.");
  expect((await update.locator("table.diff tr.add").allTextContents()).join("\n")).toContain("source: [");
  const added = proposals.getByRole("listitem", { name: `Add memory ${add.memoryId}` });
  expect(await added.locator("table.diff tr.add").count()).toBeGreaterThan(3);
  expect(await added.locator("table.diff tr.del").count()).toBe(0);

  // Accept: the file is written, the decision recorded, and the item leaves the list.
  expect(await added.getByRole("button", { name: "Accept only" }).count()).toBe(1);
  await added.getByRole("button", { name: "Accept & Verify" }).click();
  await proposals.getByText("Memory accepted and verified locally.").waitFor();
  await countIs(items, 2);
  // Accepted by the developer: written approved and verified that day (milestone thirteen), the core's local day.
  const day = /^approved: "(\d{4}-\d{2}-\d{2})"$/m.exec(readFileSync(add.target, "utf8"))?.[1];
  expect(readFileSync(add.target, "utf8")).toBe(withFrontmatter(add.after, { approved: day, verified: day }));

  // Edit then accept: the edited text is what is written.
  const edit = proposals.getByRole("listitem", { name: "Edit AGENTS.md" });
  await edit.getByRole("button", { name: "Edit" }).click();
  const text = edit.getByRole("textbox");
  expect(await text.inputValue()).toBe("# Agents\n\nBe brief. Use the rename script.\n");
  await text.fill("# Agents\n\nBe brief. Rename with the script.\n");
  await edit.getByRole("button", { name: "Accept edited" }).click();
  await countIs(items, 1);
  expect(readFileSync(join(box.work, "AGENTS.md"), "utf8")).toBe("# Agents\n\nBe brief. Rename with the script.\n");

  // Reject: nothing is written.
  await update.getByRole("button", { name: "Reject" }).click();
  await proposals.getByText("No proposals wait for a decision.").waitFor();
  expect(readFileSync(join(box.work, ".quartermaster", "memory", "use-bun-1a2b3c.md"), "utf8")).toContain("Use `bun test`.\n");

  expect(ofType("proposal_decision").map((d) => [d.proposalId, d.decision, d.edited ?? false])).toEqual([
    ["p1", "accepted", false],
    ["p3", "accepted", true],
    ["p2", "rejected", false],
  ]);
  expect(existsSync(add.target)).toBe(true);
});

test("a decision the core refuses is shown on the item, which stays", async () => {
  fake.script({ chunks: ["Renamed."] }, { chunks: ["```json\n" + JSON.stringify({ proposals: [PROPOSALS[2]] }) + "\n```"] });
  expect((await box.run(RUN, "rename the widget\n/retro\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
  // The file changes after the proposal was made.
  writeFileSync(join(box.work, "AGENTS.md"), "# Agents\n\nChanged by hand.\n");

  core = await serve(box);
  await page.goto(core.open);
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#drawer").locator("#analysis-view").selectOption("proposals");
  const item = page.getByRole("listitem", { name: "Edit AGENTS.md" });
  await item.getByRole("button", { name: "Accept", exact: true }).click();
  await item.getByRole("alert").getByText("has changed since the proposal was made").waitFor();
  expect(readFileSync(join(box.work, "AGENTS.md"), "utf8")).toBe("# Agents\n\nChanged by hand.\n");
  expect(box.records()[0]!.some((e) => e.type === "proposal_decision")).toBe(false);
});

/** Wait, up to five seconds, for `locator` to match `n` elements. */
async function countIs(locator: ReturnType<Page["locator"]>, n: number): Promise<void> {
  for (let tries = 0; tries < 100 && (await locator.count()) !== n; tries++) await Bun.sleep(50);
  expect(await locator.count()).toBe(n);
}
