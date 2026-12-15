/** Scripted services for the installed Windows app. All three endpoints stay on
 * loopback, including model discovery, sign-in and token refresh. */
import { openSettingsPage } from "../test/settings-navigation.ts";
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { startFakeCodex } from "../test/fake-codex.ts";
import { startFakeCopilot } from "../test/fake-copilot.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import type { Sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

export function desktopFixtures(box: Sandbox) {
  const anthropic = startFakeProvider();
  const copilot = startFakeCopilot();
  const codex = startFakeCodex();
  const providers = [
    ["anthropic", "claude-sonnet-4-5", anthropic, 200_000],
    ["copilot", "gpt-4.1", copilot.chat, 64_000], // prompt limit, below the 128k window
    ["codex", "gpt-5.6-luna", codex.chat, 272_000],
  ] as const;
  const key = "sk-ant-local-fixture-not-a-real-key";
  const launch = () => desktopWindow(box, anthropic.url, false, { ...copilot.env, ...codex.env, QM_NO_BROWSER: "1" });
  const stop = () => Promise.all([anthropic.stop(), copilot.stop(), codex.stop()]);
  const secrets = () => [key, copilot.deviceCode, copilot.githubToken, ...copilot.copilotTokens, codex.accountId, ...codex.accessTokens, ...codex.refreshTokens, ...codex.codes];

  async function signIn(page: Page, provider: typeof providers[number][0]) {
    const card = page.locator('#providers [data-provider="' + provider + '"]');
    if (provider === "copilot") copilot.pendingPolls = 3;
    await card.getByRole("button", { name: "Log in", exact: true }).click();
    if (provider === "anthropic") {
      await card.getByLabel("Anthropic API key").fill(key);
      await card.getByRole("button", { name: "Save key", exact: true }).click();
    } else if (provider === "copilot") {
      await card.locator(".user-code", { hasText: copilot.userCode }).waitFor();
    } else {
      const address = await card.locator(".login-flow .address").textContent();
      assert(address && address.startsWith(codex.url + "/oauth/authorize?"));
      const back = (await fetch(address, { redirect: "manual" })).headers.get("location");
      assert(back && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/auth\/callback/.test(back));
      assert.equal((await fetch(back, { redirect: "error" })).status, 200);
    }
    await card.locator(".login-state", { hasText: /^Logged in/ }).waitFor();
  }

  return { providers, launch, signIn, stop, secrets };
}

/** Set QM_TEST_PROVIDER to codex or copilot to run the same local scenario on
 * Responses or Chat Completions. Anthropic Messages remains the default. */
export function desktopFixture(box: Sandbox) {
  const name = process.env.QM_TEST_PROVIDER ?? "anthropic";
  assert(["anthropic", "copilot", "codex"].includes(name), "Unknown local fixture");
  const { providers, launch, signIn, stop } = desktopFixtures(box);
  const [provider, model, server, limit] = providers.find(([id]) => id === name)!;
  console.log("Local fixture", provider, model);
  async function login(page: Page) {
    await openSettingsPage(page, "Providers");
    await signIn(page, provider);
  }
  async function select(page: Page) {
    await page.getByLabel("Provider", { exact: true }).selectOption(provider);
    await page.getByLabel("Model", { exact: true }).selectOption(model);
  }
  function messages(index: number) {
    const { json } = server.requests.at(index)!;
    const items = provider === "codex" ? json.input : json.messages;
    assert(Array.isArray(items));
    return items;
  }
  function output(id: string): string {
    // Responses combines the call ID and the provider's item ID in the record.
    const matches = box.records().flat().filter(event => {
      if (event.type !== "tool_result") return false;
      const { toolCallId } = event.message as { toolCallId: string };
      return (provider === "codex" ? toolCallId.replace(/\|fc_fake_\d+$/, "") : toolCallId) === id;
    });
    assert.equal(matches.length, 1, id);
    const { content } = matches[0]!.message as { content: { text: string }[] };
    return content[0]!.text;
  }
  return { server, launch, login, select, messages, output, limit, stop };
}
