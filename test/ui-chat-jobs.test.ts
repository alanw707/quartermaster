import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { eventually, sandbox, serve, type Served } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("chat stops only the selected worker and keeps the lead, sibling and draft", async () => {
  const box = sandbox(),
    fake = startFakeProvider(60);
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: ["Three projects."] },
      {
        chunks: [],
        toolUse: {
          id: "pair",
          name: "delegate",
          input: {
            jobs: [
              {
                agent: "explorer",
                title: "Add Windows desktop control",
                brief: "SCANALPHA inspect the UI",
                access: "read",
              },
              {
                agent: "explorer",
                title: "Test Windows desktop control",
                brief: "SCANBETA check the tests",
                access: "read",
              },
            ],
          },
        },
      },
      { chunks: ["Scanning", " alpha"], holdLast: true, match: "SCANALPHA" },
      { chunks: ["Scanning", " beta"], holdLast: true, match: "SCANBETA" },
      { chunks: ["Still checking", " done"], match:"Keep checking", holdLast:true },
      { chunks: ["Finished."] },
      { chunks: ["Worker reported."] },
    );
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(core.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).click();
    const response = await core.api("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        permissionLevel: "ask",
        cwd: box.work,
        mode: "lead",
      }),
    });
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    await page.getByRole("button", { name: "Continue conversation" }).click();
    const field = page.locator(".cc #field-message");
    await field.fill("How many projects?");
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("Three projects.").waitFor();
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    const originalSize = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 640 });
    await eventually("small Command center keeps the composer visible", () => page.locator(".cc #composer").evaluate(el =>
      el.getBoundingClientRect().bottom <= 641 && el.getBoundingClientRect().right <= 321));
    await page.setViewportSize(originalSize);
    await field.fill("Run both checks");
    await field.press("Enter");
    await page.getByRole("button", { name: "Manage jobs (2)" }).waitFor();
    const active = page.locator('.cc-job[data-state="working"]');
    expect(await active.count()).toBe(2);
    expect(await active.filter({ hasText: "How many projects?" }).count()).toBe(0);
    const cancellations: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/cancel")) cancellations.push(new URL(r.url()).pathname);
    });
    await field.fill("Stop the desktop control task");
    await field.press("Control+Enter");
    const picker = page.getByRole("region", { name: "Manage jobs" });
    await picker.getByText(/Choose one job/).waitFor();
    expect(await picker.getByRole("button", { name: "Stop job", exact: true }).count()).toBe(2);
    expect(cancellations).toHaveLength(0);
    await field.fill("Keep my draft");
    await picker.locator(".cc-control-row").filter({ hasText: "Add Windows" }).getByRole("button").click();
    await active.filter({ hasText: "Add Windows" }).waitFor({ state: "hidden" });
    await active.filter({ hasText: "Test Windows" }).waitFor();
    expect(cancellations).toHaveLength(1);
    expect(cancellations[0]).toStartWith("/api/sessions/" + id + "/workers/");
    expect(await field.inputValue()).toBe("Keep my draft");
    await picker.getByRole("button", { name: "Dismiss" }).click();
    await page.getByRole("button", { name: "Manage jobs (1)" }).click();
    expect(await picker.innerText()).toContain("Test Windows");
    expect(await field.inputValue()).toBe("Keep my draft");
    await picker.getByRole("button", { name: "Message", exact: true }).click();
    await picker.getByRole("textbox", { name: "Worker message" }).fill("Keep checking");
    expect(await field.inputValue()).toBe("Keep my draft");
    const delivered = page.waitForResponse(r => r.url().includes("/workers/") && r.url().endsWith("/messages"));
    await picker.getByRole("button", {name:"Send message"}).click();
    expect((await delivered).ok()).toBe(true);
    await eventually("only the selected worker gets the message", () => fake.requests.some(r => JSON.stringify(r).includes("Keep checking")));
    const received = fake.requests.filter(r=>JSON.stringify(r).includes("Keep checking"));
    expect(received).toHaveLength(1);
    expect(JSON.stringify(received[0])).toContain("SCANBETA");
    await picker.getByRole("button",{name:"Dismiss"}).click();
    await page.getByRole("button",{name:"Manage jobs (1)"}).click();
    fake.release();
    await picker.getByText("No longer running", { exact: false }).waitFor();
    expect(await picker.getByRole("button", { name: "Stop…" }).count()).toBe(0);
    expect(JSON.stringify(fake.requests)).not.toContain("Stop the desktop control task");
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 45000);
