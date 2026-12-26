import {sub} from './sub.mjs';
const p='test/ui-sidebar.test.ts';
sub(p,'import { startFakeProvider,','import { screenshot } from "./chat-image-fixture.ts";\nimport { startFakeProvider,');
sub(p,'test("folder removal includes',`test("delete opens for the current idle session with an empty or image-only draft", async () => {
  await open();
  const id = await startByApi();
  const row = page.locator(\x60#sidebar [data-session="\x24{id}"]\x60);
  await row.locator("a").click();
  await page.locator("#live").waitFor();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  for (const attached of [false, true]) {
    if (attached) {
      await page.locator("#composer input[type=file]").setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: screenshot });
      await page.getByAltText("Screenshot preview").waitFor({ timeout: 5000 });
    }
    await row.hover();
    await row.locator(".delete-session").click();
    await modal.waitFor({ timeout: 3000 });
    expect(await modal.getByText(/Unsent drafts/).isVisible()).toBe(attached);
    await modal.getByRole("button", { name: "Cancel" }).click();
    await modal.waitFor({ state: "detached" });
    expect(await row.isVisible()).toBe(true);
    expect(inTrash(id)).toBe(false);
  }
  expect(await page.getByAltText("Screenshot preview").isVisible()).toBe(true);
}, 30_000);

test("folder removal includes`);
