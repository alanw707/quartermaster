import { openSettingsPage } from "./settings-navigation.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeCodex, type FakeCodex } from "./fake-codex.ts";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Providers screen (milestone four, ticket 11), driven in the installed
 * Edge through Playwright against the real `qm serve` and the fake login
 * servers: each of the three logins, logout, and a 409 "run qm login" in the
 * app linking to the screen. Nothing secret may reach the page.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-page-0000-pasted-not-real";

let browser: Browser;
let page: Page;
let box: Sandbox;
let copilot: FakeCopilot;
let codex: FakeCodex;
let core: Served | undefined;
/** Every answer from the core's API the page received. */
let received: Promise<string>[];

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  box = sandbox();
  copilot = startFakeCopilot();
  codex = startFakeCodex();
  core = await serve(box, { ...copilot.env, ...codex.env, QM_NO_BROWSER: "1" });
  page = await browser.newPage();
  received = [];
  page.on("response", (response) => {
    // JSON answers only: the session list's event stream never ends (and carries no login).
    if (new URL(response.url()).pathname.startsWith("/api/") && response.headers()["content-type"]?.startsWith("application/json")) {
      received.push(response.text().catch(() => ""));
    }
  });
});

afterEach(async () => {
  await page.close();
  await core?.stop();
  core = undefined;
  await copilot.stop();
  await codex.stop();
  box.cleanup();
});

const panel = (name: string) => page.locator(`#providers [data-provider="${name}"]`);
const credentials = () => JSON.parse(readFileSync(join(box.home, "credentials.json"), "utf8"));

async function openProviders() {
  await page.goto(core!.open);
  await openSettingsPage(page, "Providers");
  await page.locator("h2", { hasText: "Providers" }).waitFor();
}

/** Nothing in any answer the page got, nor on the page, carries one of these. */
async function expectNoSecretReachedThePage(secrets: string[]) {
  const texts = [...(await Promise.all(received)), await page.content()].join("\n");
  for (const secret of secrets) {
    expect(secret.length).toBeGreaterThan(5);
    expect(texts).not.toContain(secret);
  }
}

test("Anthropic: a pasted key is saved, never shown again; Log out removes it", async () => {
  await openProviders();
  expect(await panel("anthropic").locator(".login-state").textContent()).toBe("Not logged in");
  // Not logged in, Log in is the primary action; Copilot's Enterprise field waits behind a link.
  expect(await panel("anthropic").getByRole("button", { name: "Log in" }).getAttribute("class")).toBe("primary");
  expect(await panel("copilot").getByLabel("GitHub Enterprise domain").count()).toBe(0);
  await panel("copilot").getByRole("button", { name: "Using GitHub Enterprise?" }).click();
  await panel("copilot").getByLabel("GitHub Enterprise domain").waitFor();
  await panel("anthropic").getByRole("button", { name: "Log in" }).click();
  const field = panel("anthropic").getByLabel("Anthropic API key");
  expect(await field.getAttribute("type")).toBe("password");
  await field.fill(KEY);
  await panel("anthropic").getByRole("button", { name: "Save key" }).click();
  await panel("anthropic").locator(".login-state", { hasText: /^Logged in/ }).waitFor();
  expect(credentials().anthropic).toEqual({ kind: "api-key", key: KEY });
  await expectNoSecretReachedThePage([KEY]);

  // Log out asks first: No keeps the login, Yes removes it.
  await panel("anthropic").getByRole("button", { name: "Log out" }).click();
  await panel("anthropic").getByText("Log out of Anthropic?").waitFor();
  await panel("anthropic").getByRole("button", { name: "No" }).click();
  expect(credentials().anthropic).toEqual({ kind: "api-key", key: KEY });
  await panel("anthropic").getByRole("button", { name: "Log out" }).click();
  await panel("anthropic").getByRole("button", { name: "Yes" }).click();
  await panel("anthropic").locator(".login-state", { hasText: /^Not logged in/ }).waitFor();
  expect(credentials().anthropic).toBeUndefined();
}, 30_000);

test("Copilot: the device code and address are shown, and the screen follows the approval to logged in", async () => {
  copilot.pendingPolls = 4;
  await openProviders();
  await panel("copilot").getByRole("button", { name: "Log in" }).click();
  await panel("copilot").locator(".user-code", { hasText: copilot.userCode }).waitFor();
  expect(await panel("copilot").locator(".address").textContent()).toBe("https://github.com/login/device");
  await panel("copilot").locator(".login-state", { hasText: /^Logged in/ }).waitFor({ timeout: 15_000 });
  await panel("copilot").getByText("Logged in to GitHub Copilot.").waitFor();
  expect(credentials().copilot.githubToken).toBe(copilot.githubToken);

  // The login's calls are in the network log.
  const network = await core!.json("/api/network");
  const features = network.entries.map((e: any) => `${e.provider} ${e.feature}`);
  expect(features).toContain("copilot login");
  expect(features).toContain("copilot token exchange");
  await expectNoSecretReachedThePage([copilot.githubToken, copilot.deviceCode, ...copilot.copilotTokens]);

  await panel("copilot").getByRole("button", { name: "Log out" }).click();
  await panel("copilot").getByRole("button", { name: "Yes" }).click();
  await panel("copilot").locator(".login-state", { hasText: /^Not logged in/ }).waitFor();
}, 30_000);

test("Codex: the core takes the browser's return to its callback", async () => {
  await openProviders();
  await panel("codex").getByRole("button", { name: "Log in" }).click();
  const address = panel("codex").locator(".login-flow .address");
  await address.waitFor();
  const url = (await address.textContent())!;
  expect(url.startsWith(`${codex.url}/oauth/authorize?`)).toBe(true);
  await panel("codex").getByText("Waiting for the browser to come back to").waitFor();

  // The browser signs in and comes back to the core.
  const back = (await fetch(url, { redirect: "manual" })).headers.get("location")!;
  expect((await fetch(back)).status).toBe(200);
  await panel("codex").locator(".login-state", { hasText: /^Logged in/ }).waitFor({ timeout: 15_000 });
  expect(credentials().codex.accountId).toBe(codex.accountId);
  await expectNoSecretReachedThePage([codex.accountId, ...codex.accessTokens, ...codex.refreshTokens, ...codex.codes]);
}, 30_000);

test("Codex: the address the browser ended on, pasted, finishes the sign-in", async () => {
  await openProviders();
  await panel("codex").getByRole("button", { name: "Log in" }).click();
  const address = panel("codex").locator(".login-flow .address");
  await address.waitFor();
  const back = (await fetch((await address.textContent())!, { redirect: "manual" })).headers.get("location")!;
  await panel("codex").getByLabel("Address the browser ended on").fill(back);
  await panel("codex").getByRole("button", { name: "Finish sign-in" }).click();
  await panel("codex").locator(".login-state", { hasText: /^Logged in/ }).waitFor({ timeout: 15_000 });
  expect(credentials().codex.kind).toBe("codex");
  // The page sent the code to the core; nothing sent it back.
  await expectNoSecretReachedThePage([codex.accountId, ...codex.accessTokens, ...codex.refreshTokens]);
}, 30_000);

test("a 409 'run qm login' in the app links to the Providers screen, where the login is made", async () => {
  await page.goto(core!.open);
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("copilot");
  const alert = page.locator("#new-session-form").getByRole("alert");
  await alert.getByText("Run: qm login copilot").waitFor();
  await alert.getByRole("link", { name: "Log in to copilot on the Providers screen" }).click();

  await page.locator("h2", { hasText: "Providers" }).waitFor();
  expect(await panel("copilot").getAttribute("class")).toContain("focused");
  await panel("copilot").getByRole("button", { name: "Log in" }).click();
  await panel("copilot").locator(".login-state", { hasText: /^Logged in/ }).waitFor({ timeout: 15_000 });

  // Back on the form, the provider's models list.
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("copilot");
  await page.getByLabel("Model").locator("option", { hasText: "claude-sonnet-4.5" }).waitFor({ state: "attached" });
  expect(existsSync(join(box.home, "credentials.json"))).toBe(true);
}, 30_000);

test("Home keeps the unsent chat through provider login and returns without sending", async () => {
  page.setDefaultTimeout(6500);
  await page.goto(core!.open);
  await page.getByRole("button", { name: "Start a session" }).click();
  const draft = page.getByLabel("What would you like to work on?");
  await draft.fill("Help me outline the proposal");
  await page.getByLabel("Provider", {exact:true}).selectOption("anthropic");
  await page.getByRole("button", {name: "Connect anthropic", exact:true}).click();
  await panel("anthropic").getByRole("button", {name: "Log in"}).click();
  await panel("anthropic").getByLabel("Anthropic API key").fill(KEY);
  await panel("anthropic").getByRole("button", {name: "Save key"}).click();
  await page.getByRole("button", {name:"Back to new session"}).click();
  expect(await draft.inputValue()).toBe("Help me outline the proposal");
  expect(await page.getByLabel("Provider", {exact:true}).inputValue()).toBe("anthropic");
  // Once the folder is checked.
  await page.locator("#new-session-form button[type=submit]:enabled", {hasText:"Send"}).waitFor();
  expect(box.records()).toHaveLength(0);
}, 30000);

test("failed login returns to an unsent Home question without creating a session", async () => {
  page.setDefaultTimeout(6000);
  await page.goto(core!.open);
  await page.getByRole("button", {name:"Start a session"}).click();
  const draft = page.getByLabel("What would you like to work on?");
  await draft.fill("Keep this question");
  await page.getByLabel("Provider", {exact:true}).selectOption("anthropic");
  await page.getByRole("button", {name:"Connect anthropic"}).click();
  await page.route("**/anthropic/login", r => r.fulfill({status:503,json:{error:"Provider offline"}}));
  await panel("anthropic").getByRole("button", {name:"Log in"}).click();
  await panel("anthropic").getByText(/Provider offline/).waitFor();
  await page.getByRole("button", {name:"Back to new session"}).click();
  expect(await draft.inputValue()).toBe("Keep this question");
  expect(box.records()).toHaveLength(0);
},20000);
