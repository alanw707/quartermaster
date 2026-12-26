import {add,sub} from './sub.mjs';
sub('test/memory.test.ts','expect(start(second).settings.memory).toEqual({ recall: false, recallCount: 1 });','expect(start(second).settings.memory).toEqual({ recall: false, recallCount: 1, integrity: false });');
sub('test/harness.ts','e5bd916baaa98a2e861e03ea61f519de12bc2215a5872ff1ca224b8cf53b2a67','38779c75e9c43b3eb36aecce0b2d4537fccae6dd76505e2ff7923a267cb35112');
add('test/ui-memory-provenance.test.ts',`
test("Memory Integrity requires local review of the displayed revision and allows explicit expiry", async () => {
  const id = "fact-222222";
  write(join(box.home, "config.json"), JSON.stringify({ memory: { integrity: true } }));
  write(projectFile(id), "---\\ndescription: Widget policy\\ntype: project\\npinned: true\\n---\\nPrefer the checked implementation.\\n");
  core = await serve(box);
  page = await browser.newPage();
  await page.goto(core.open);
  await openSettingsPage(page, "Settings");
  await page.getByLabel("Project folder").fill(box.work);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.locator(".settings-sections").getByRole("button", { name: "Memory", exact: true }).click();
  const row = page.locator('[data-memory="fact-222222"]');
  await row.getByText(/Automatic use withheld: .*needs local verification/).waitFor({ timeout: 5000 });
  await row.getByRole("button", { name: "Widget policy" }).click();
  await row.getByRole("button", { name: "Verify", exact: true }).click();
  await row.getByText("Eligible for automatic use").waitFor({ timeout: 5000 });
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await row.getByLabel("Use through (optional)").fill("2020-01-01");
  await row.getByRole("button", { name: "Save", exact: true }).click();
  await row.getByText(/Automatic use withheld: .*expired/).waitFor({ timeout: 5000 });
  expect(readFileSync(projectFile(id), "utf8")).toContain("expires: 2020-01-01");
}, 30_000);
`);
