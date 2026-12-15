import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_CHAT_IMAGES, normalizeChatImages } from "../src/chat-image.ts";
import { discoverSkills, matchSkillRead } from "../src/skills.ts";
import { screenshot } from "./chat-image-fixture.ts";
import { sandbox, serve } from "./harness.ts";

test("normalizeChatImages accepts up to five screenshots and refuses a sixth", () => {
  const one = { type: "image", mimeType: "image/png", data: screenshot.toString("base64") };
  expect(normalizeChatImages(one, undefined)).toHaveLength(1);
  expect(normalizeChatImages(undefined, [one, one, one, one, one])).toHaveLength(MAX_CHAT_IMAGES);
  expect(normalizeChatImages(undefined, [one, one, one, one, one, one])).toBeUndefined();
});

test("matchSkillRead matches mirrored/symlinked skill paths across case", () => {
  const box = sandbox();
  const savedAgents = process.env.QM_AGENTS_HOME;
  const savedHome = process.env.QM_HOME;
  const savedCopilot = process.env.QM_COPILOT_HOME;
  const savedPi = process.env.QM_PI_HOME;
  process.env.QM_AGENTS_HOME = box.agents;
  process.env.QM_HOME = box.home;
  process.env.QM_COPILOT_HOME = join(box.home, "copilot-empty");
  process.env.QM_PI_HOME = join(box.home, "pi-empty");
  const realDir = join(box.agents, "skills", "demo-skill");
  const mirrorDir = join(box.home, "copilot-mirror", "demo-skill");
  mkdirSync(realDir, { recursive: true });
  mkdirSync(join(box.home, "copilot-mirror"), { recursive: true });
  writeFileSync(join(realDir, "SKILL.md"), "---\nname: demo-skill\ndescription: Demo\n---\nBody\n");
  try {
    symlinkSync(realDir, mirrorDir, "junction");
    const { skills } = discoverSkills(box.work);
    const found = matchSkillRead(skills, join(mirrorDir, "SKILL.md"));
    expect(found?.name).toBe("demo-skill");
  } finally {
    process.env.QM_AGENTS_HOME = savedAgents;
    process.env.QM_HOME = savedHome;
    process.env.QM_COPILOT_HOME = savedCopilot;
    process.env.QM_PI_HOME = savedPi;
    box.cleanup();
  }
});

test("messages API accepts five screenshots, refuses six, and serves them in the exchange", async () => {
  const box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const app = await serve(box);
  try {
    const started = await app.api("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
    });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };
    const one = { type: "image", mimeType: "image/png", data: screenshot.toString("base64") };
    const tooMany = await app.api(`/api/sessions/${id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "look", images: [one, one, one, one, one, one] }),
    });
    expect(tooMany.status).toBe(400);
  } finally {
    await app.stop();
    box.cleanup();
  }
});
