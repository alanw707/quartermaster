import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** Calm Exchange: compact and expanded tool cards in Edge against the real core and fake provider. */

const KEY = "sk-ant-test-0000-not-a-real-key";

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
  page = await browser.newPage();
  await page.setViewportSize({ width: 1200, height: 900 });
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** A session opened in the page, yolo unless the test needs approval. */
async function open(permissionLevel = "yolo"): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  return id;
}

/** Two reads and a search that finds nothing, then a write, a command that fails, and the answer. */
function scriptTheWork(): void {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "a.txt" } } },
    { chunks: [], toolUse: { id: "toolu_r2", name: "read", input: { path: "b.txt" } } },
    { chunks: [], toolUse: { id: "toolu_g1", name: "grep", input: { pattern: "zzz-nowhere" } } },
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "c.txt", content: "one\ntwo\n" } } },
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "exit 2" } } },
    { chunks: ["All done."] },
  );
}

test("reads and a search fold into one Explored row; a search with no matches is dimmed; cards open with no body until opened, a failed one too", async () => {
  await Bun.write(`${box.work}/a.txt`, "alpha\n");
  await Bun.write(`${box.work}/b.txt`, "beta\n");
  const id = await open();
  scriptTheWork();
  expect((await post(`/api/sessions/${id}/messages`, { text: "look around" })).status).toBe(202);
  const live = page.locator("#live");
  await live.getByText("All done.").waitFor();
  await live.locator("details.worked > summary").click();

  // One Explored row for the two reads and the search: named, counted, and closed.
  const explored = live.locator(".card.explored");
  await explored.waitFor();
  expect(await explored.count()).toBe(1);
  expect(await explored.locator("summary").textContent()).toBe("Exploreda.txt, b.txt, /zzz-nowhere/3 calls");
  expect(await explored.locator(".card").count()).toBe(0);
  // Opened, each call's card, closed; the search that found nothing is dimmed, not red.
  await explored.locator("summary").first().click();
  await explored.locator(".card").first().waitFor();
  expect(await explored.locator(".card").count()).toBe(3);
  const search = explored.locator(".card[data-tool='grep']");
  expect(await search.getAttribute("class")).toContain("dim");
  expect(await search.getAttribute("class")).not.toContain("failed");
  expect(await search.locator(".status").textContent()).toBe("no matches");

  // A closed card has nothing but its line in the page: no diff, no command, no output.
  const write = live.locator(".card[data-tool='write']");
  expect(await write.locator("details > :not(summary)").count()).toBe(0);
  expect(await write.locator(".status").textContent()).toBe("+2 -0");
  // A failed call is closed too, marked red with its status.
  const failed = live.locator(".card[data-tool='shell']");
  expect(await failed.getAttribute("class")).toContain("failed");
  expect(await failed.locator(".status").textContent()).toBe("exit 2");
  expect(await failed.locator("details").getAttribute("open")).toBeNull();

  // A click opens one card, and its body is rendered then.
  await write.locator("summary").click();
  await write.locator(".diff, pre").first().waitFor();
  expect(await failed.locator("details").getAttribute("open")).toBeNull();

  // No log lines between the cards (critique live#10): yolo's decisions are the head's to say, and the
  // turn's usage is one quiet line, its full account folded under it.
  expect(await live.textContent()).not.toContain("(by yolo)");
  const usage = live.locator("details.item.usage");
  expect(await usage.count()).toBe(1);
  expect(await usage.locator("summary").textContent()).toMatch(/^[\d.]+k? tokens · \$[\d.]+$/);
  expect(await usage.getAttribute("open")).toBeNull();
  expect(await usage.locator("pre").textContent()).toContain("turn 1 cost: $");
}, 30_000);

test("Ctrl+O shows every card's details and hides them again, from the composer too; a click still opens one", async () => {
  await Bun.write(`${box.work}/a.txt`, "alpha\n");
  await Bun.write(`${box.work}/b.txt`, "beta\n");
  const id = await open();
  // No card yet: nothing for Ctrl+O to open, so no hint.
  await page.getByLabel("Message").waitFor();
  expect(await page.locator(".foot-hint").count()).toBe(0);
  scriptTheWork();
  expect((await post(`/api/sessions/${id}/messages`, { text: "look around" })).status).toBe(202);
  const live = page.locator("#live");
  await live.getByText("All done.").waitFor();
  await live.locator("details.worked > summary").click();
  const cards = live.locator(".card > details");
  const openCount = () => live.locator(".card > details[open]").count();

  expect(await openCount()).toBe(0);
  await page.getByLabel("Message").focus();
  await page.keyboard.press("Control+o");
  // Every card: the Explored row, its three calls, the write and the failed command.
  await live.locator(".card[data-tool='shell'] details[open]").waitFor();
  expect(await openCount()).toBe(await cards.count());
  expect(await cards.count()).toBe(6);
  expect(await live.locator(".card[data-tool='shell'] pre.command").textContent()).toBe("exit 2");
  await page.keyboard.press("Control+o");
  await live.locator(".card[data-tool='shell'] details[open]").waitFor({ state: "detached" });
  expect(await openCount()).toBe(0);

  // A click changes one card only.
  await live.locator(".card[data-tool='write'] summary").click();
  expect(await openCount()).toBe(1);
  for (const viewport of [{ width: 360, height: 740 }, { width: 512, height: 320 }]) {
    await page.setViewportSize(viewport);
    const details = page.getByRole("button", { name: "Details", exact: true });
    expect(await details.isVisible()).toBe(true);
    await details.click();
    expect(await openCount()).toBe(6);
    const hide = page.getByRole("button", { name: "Hide details", exact: true });
    const bounds = (await hide.boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
    await hide.click();
    expect(await openCount()).toBe(0);
  }
}, 30_000);

test("the Working Line in the footer counts the turn's tokens and the context as it runs, then says the last turn's", async () => {
  const id = await open();
  fake.script(
    { chunks: [], toolUse: { id: "toolu_wl1", name: "ls", input: { path: "." } }, usage: { input: 30_000, output: 500 } },
    { chunks: ["Thinking it over", " and more."], holdLast: true, usage: { input: 40_000, output: 600 } },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "go" })).status).toBe(202);
  const line = page.locator(".working-line");
  // After the first response: its figures; the second response is streaming, counted locally.
  await line.getByText(/Working \d+s · ~30\.\dk tokens · context 15%/).waitFor();
  // The context opens Usage in the drawer.
  await line.getByRole("button", { name: /context 15%/ }).click();
  await page.locator("#drawer").waitFor();
  fake.release();
  await page.locator("#live").getByText("and more.").waitFor();
  // After the turn: the turn's own figures, as the last turn's.
  await line.getByText(/^Last turn \d+s · 71\.1k tokens · context 20%$/).waitFor();
  // The footer's one context figure: no second meter in the composer (critique live#5).
  expect(await page.locator(".live-foot .context-figure").count()).toBe(1);
}, 30_000);

test("reading sideways and selecting backwards in streamed code survives the final edit and highlighting", async () => {
  const id = await open();
  const first = 'const name = "' + "example ".repeat(80) + '";\n';
  const body = Array.from({ length: 120 }, (_, i) => "// line " + i + "\n");
  fake.script(
    { chunks: [], thinking: ["Inspect files"], toolUse: { id: "toolu_before", name: "ls", input: { path: "." } } },
    { chunks: ["~~~ts\n" + first, ...body, "console.log(name);\n~~~\n"], holdLast: true, chunkDelayMs: 12 },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "show code" })).status).toBe(202);
  const pre = page.locator("#live .reply pre");
  await pre.waitFor();
  expect(await page.locator("#live div.thinking").innerText()).toBe("Inspect files");
  const read = () => pre.evaluate((node: any) => {
    const selection = node.ownerDocument.getSelection();
    return [node.scrollLeft, selection.toString(), selection.getRangeAt(0).endContainer === selection.anchorNode];
  });
  await pre.evaluate((node: any) => {
    const text = node.querySelector("code").firstChild;
    node.ownerDocument.getSelection().setBaseAndExtent(text, 10, text, 0);
    node.scrollLeft = 180;
  });
  const current = await pre.textContent();
  expect(current).not.toContain("// line 119");
  await pre.getByText(/line 119/).waitFor();
  expect(await read()).toEqual([180, "const name", true]);
  fake.release();
  await pre.locator(".hljs-keyword").first().waitFor();
  expect(await pre.textContent()).toBe(first + body.join("") + "console.log(name);\n");
  expect(await read()).toEqual([180, "const name", true]);
}, 30000);

test("a selection in the current paragraph stays in place as the reply grows", async () => {
  const id = await open();
  fake.script({ chunks: ["Start here", " then keep reading."], holdLast: true });
  expect((await post(`/api/sessions/${id}/messages`, { text: "reply" })).status).toBe(202);
  const p = page.locator("#live .reply p");
  await p.evaluate((node: any) => {
    node.ownerDocument.getSelection().setBaseAndExtent(node.firstChild, 6, node.firstChild, 10);
  });
  fake.release();
  await page.getByText("Start here then keep reading.", { exact: true }).waitFor();
  expect(await p.evaluate((node: any) => node.ownerDocument.getSelection().toString())).toBe("here");
}, 30000);

test("a table streamed a piece at a time never shows its pipes as text, and the finished reply is a table", async () => {
  // The screenshot's reply: a table whose header row arrives well before the row under it.
  const reply = "Compared:\n\n| Behaviour | Economy | Notes |\n|---|:---:|---|\n| Streams | Low | ok |\n| Waits | High | slow |\n\nThat is all.";
  const pieces = reply.match(/[\s\S]{1,4}/g)!;
  await open();
  // Every render of the streaming reply, as the page drew it.
  await page.evaluate(`window.qmDrawn = []; new MutationObserver(() => {
    for (const reply of document.querySelectorAll("#live .item.reply .markdown")) window.qmDrawn.push(reply.innerHTML);
  }).observe(document.getElementById("live"), { subtree: true, childList: true, characterData: true })`);
  // Slow enough that a busy machine still draws it piece by piece.
  fake.script({ chunks: pieces, chunkDelayMs: 50 });
  await page.getByLabel("Message").fill("compare them");
  await page.getByLabel("Message").press("Enter");
  await page.locator("#live .item.reply table").waitFor();
  await page.locator("#live .item.reply", { hasText: "That is all." }).waitFor();
  const drawn = (await page.evaluate("window.qmDrawn")) as string[];
  expect(drawn.length).toBeGreaterThan(10);
  for (const html of drawn) {
    const prose = html.replace(/<pre>[\s\S]*?<\/pre>/g, "");
    if (/<p>[^<]*\|/.test(prose)) throw new Error(`a table row was drawn as text:\n${html}`);
  }
  expect(await page.locator("#live .item.reply table tbody tr").count()).toBe(2);
});

test("queued chips sit in the composer's column, no wider than it, and show their whole text on hover", async () => {
  // Wide, so the column is narrower than the footer and a chip list out of it would show.
  await page.setViewportSize({ width: 1900, height: 900 });
  await open();
  fake.script({ chunks: ["Working on it", " now."], holdLast: true }, { chunks: ["Steered."] });
  await page.getByLabel("Message").fill("start");
  await page.getByLabel("Message").press("Enter");
  await page.locator("#live").getByText("Working on it").waitFor();
  const long = "also check the README and every file it links to, then the changelog, then the docs folder from top to bottom";
  await page.getByLabel("Message").fill(long);
  await page.getByLabel("Message").press("Control+Enter");
  const chip = page.locator("#queue .chip.followUp");
  await chip.waitFor();
  const box = (await page.locator(".composer-box").boundingBox())!;
  const list = (await page.locator("#queue").boundingBox())!;
  const shown = (await chip.boundingBox())!;
  expect(Math.abs(list.x - box.x)).toBeLessThan(2);
  expect(Math.abs(list.width - box.width)).toBeLessThan(2);
  expect(shown.x).toBeGreaterThanOrEqual(box.x - 1);
  expect(shown.x + shown.width).toBeLessThanOrEqual(box.x + box.width + 1);
  expect(await chip.locator(".chip-text").getAttribute("title")).toBe(long);
  fake.release();
});

test("the model menu opens over the Exchange, whole: the footer does not clip it", async () => {
  await open();
  await page.locator(".model-button").click();
  const menu = page.getByRole("menu", { name: "Model" });
  await menu.getByRole("menuitemradio").nth(2).waitFor();
  // Every model shown within the menu's own scroll box is the one the page draws at its place: nothing covers or cuts it.
  const hidden = await page.evaluate(`(() => {
    const menu = document.getElementById("model-menu");
    const box = menu.getBoundingClientRect();
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')];
    return items.flatMap((item) => {
      const r = item.getBoundingClientRect();
      if (r.bottom > box.bottom || r.top < box.top) return [];
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return item.contains(at) ? [] : [item.textContent];
    });
  })()`);
  expect(hidden).toEqual([]);
  // More than a row and a half of it shows.
  expect((await menu.boundingBox())!.height).toBeGreaterThan(150);
}, 30_000);

test("the Exchange and the footer share one column", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open();
  const left = (selector: string) => page.locator(selector).first().evaluate((element: any) => element.getBoundingClientRect().left as number);
  const exchange = await left(".exchange-content");
  // Within a scrollbar's half-width: the Exchange's column is centred in the scroll box, beside its scrollbar.
  for (const selector of [".foot-line", ".composer-box"]) expect(Math.abs((await left(selector)) - exchange)).toBeLessThan(10);
}, 30_000);

test("Chat nests only quiet polls under the shell activity and keeps failures and raw details", async () => {
  const id = await open("allow-edits");
  const command = "$jobLabel = 'test';\nwhile (!(Test-Path 'finish-job')) { Start-Sleep -Milliseconds 50 }; 'job output'; exit 7";
  fake.script(
    { chunks: [], toolUse: { name: "shell", input: { command, timeout: 1 } } },
    { chunks: [], toolUse: { name: "job", input: { id: 1 } } },
    { chunks: [], toolUse: { name: "job", input: { id: 1 } } },
    { chunks: [], toolUse: { name: "job", input: { id: 99 } } },
    { chunks: [], toolUse: { name: "job", input: { id: 1, wait: 25 } } },
    { chunks: ["The job finished."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "Run and check the job" })).status).toBe(202);
  const live = page.locator("#live");
  await live.getByText("Permission needed to run a command:").waitFor();
  await live.getByRole("button", { name: "Allow", exact: true }).click();
  const activity = live.locator(".job-activity");
  const history = activity.locator(".job-polls");
  await history.getByText("2 checks · no new output").waitFor({ timeout: 8000 });
  const shell = activity.locator(".card[data-tool='shell'] > details > summary");
  expect(await shell.locator(".status").textContent()).toBe("background");
  expect(await shell.textContent()).not.toContain("#1");
  const error = live.locator(".card[data-tool='job'].failed").filter({ hasText: "error" });
  await error.waitFor();
  expect(await error.locator(".status").textContent()).toBe("error");
  // The wait itself is told in Activity, beside its job, and not in the chat as well.
  await page.locator(".activity-card .activity-task", { hasText: "Wait for finish-job to appear" }).filter({ hasText: "Waiting for command #1" }).waitFor();
  expect(await live.locator(".card[data-tool='job'][data-running='true'] details").count()).toBe(0);
  await Bun.write(`${box.work}/finish-job`, "done");
  await live.getByText("The job finished.").waitFor();

  const inspect = async (chat: typeof live) => {
    await chat.locator("details.worked > summary").click();
    expect(await chat.locator(".card[data-tool='job']").count()).toBe(2);
    const unknown = chat.locator(".card[data-tool='job'].failed", { hasText: "error" });
    expect(await unknown.locator(".status").textContent()).toBe("error");
    expect(await unknown.locator("summary").first().textContent()).not.toContain("#99");
    await unknown.locator("summary").first().click();
    await unknown.getByText("Job #99", { exact: true }).waitFor();
    await unknown.locator(".result > summary").click();
    expect(await unknown.locator(".arguments").count()).toBe(0);
    expect(await unknown.locator(".result pre").innerText()).toContain("There is no job 99.");
    const history = chat.locator(".job-activity .job-polls");
    const exit = chat.locator(".card[data-tool='job'].failed", { hasText: "exit 7" });
    await exit.locator("summary").first().click();
    await exit.locator(".result > summary").click();
    expect(await exit.locator(".arguments").count()).toBe(0);
    expect(await exit.locator(".result pre").textContent()).toContain("job output");
    const result = exit.locator(".result");
    expect(await result.evaluate(el => {
      const view = el.ownerDocument.defaultView!;
      const size = (tag: string) => parseFloat(view.getComputedStyle(el.querySelector(tag)!).fontSize);
      return size("pre") < size("summary");
    })).toBe(true);
    expect(await result.evaluate(el => el.offsetLeft)).toBe(await history.evaluate(el => el.offsetLeft));
    await history.locator(":scope > summary").click();
    await history.locator(".card[data-tool='job']").last().waitFor();
    expect(await history.locator(".card[data-tool='job']").count()).toBe(2);
    const poll = history.locator(".card[data-tool='job']").first();
    await poll.locator("summary").first().click();
    await poll.locator(".result > summary").click();
    expect(await poll.locator(".arguments").count()).toBe(0);
    expect(await poll.locator(".result pre").textContent()).toContain("(no new output)");
  };
  await inspect(live);
  // After the session ends, the same Chat is rendered from the record alone.
  expect((await post(`/api/sessions/${id}/end`)).ok).toBe(true);
  await page.locator(`#sidebar .ended[data-session="${id}"]`).getByRole("link").click();
  const recorded = page.locator("#exchange");
  await recorded.getByText("The job finished.").waitFor({ timeout: 8000 });
  await inspect(recorded);
}, 45_000);
