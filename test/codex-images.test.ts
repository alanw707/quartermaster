import { expect, test } from "bun:test";
import { startFakeCodex, loginToFakeCodex } from "./fake-codex.ts";
import { sandbox, serve } from "./harness.ts";
import { screenshot } from "./chat-image-fixture.ts";

test("desktop follows Codex image modalities on Sol, Astra and a text-only switch", async () => {
  const box = sandbox(),
    fake = startFakeCodex();
  const models = ["gpt-6.2-sol", "gpt-6.3-astra", "text-only"];
  fake.models = models.map((slug, i) => ({
    ...fake.models[0]!,
    slug,
    input_modalities: [["text", "image"], ["text", "image", "audio"], ["text"]][i],
  }));
  let app: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    expect((await loginToFakeCodex(box, fake)).code).toBe(0);
    app = await serve(box, fake.env);
    const post = (path: string, data: object) =>
      app!.api("/api/sessions" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
      });
    const started = await post("", { provider: "codex", model: models[0], cwd: box.work, permissionLevel: "ask" });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };
    const data = screenshot.toString("base64");
    for (const [i, model] of models.entries()) {
      if (i) expect((await post("/" + id + "/model", { provider: "codex", model })).ok).toBe(true);
      fake.chat.script({ chunks: ["Seen"] });
      const sent = await post("/" + id + "/messages", { text: "Look", image: { type: "image", mimeType: "image/png", data } });
      expect(sent.status).toBe(i === 2 ? 400 : 202);
      if (i === 2) break;
      for (let n = 0; n < 150; n++) {
        if (fake.chat.requests.length > i && !(await app.json("/api/sessions/" + id)).session.live.busy) break;
        await Bun.sleep(20);
      }
      const wire = JSON.stringify(fake.chat.requests[i]!.json.input);
      expect(wire).toContain("input_image");
      expect(wire).toContain("data:image/png;base64," + data);
    }
    expect(fake.chat.requests.length).toBe(2);
  } finally {
    await app?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
