import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
function update(f, fn){const s=readFileSync(f,'utf8').replaceAll('\r\n','\n');const r=fn(s);if(r!==s)writeFileSync(f,r)}
update('ui/app.tsx',s=>s.replace('function SettingsLinks() {\n  return <>{(["settings", "providers", "suggestions"] as const).map(view => (',`const settingsPages = {settings: "General", providers: "Providers", suggestions: "Suggestions"} as const;
const appPages = {sessions: "Sessions", new: "New session", settings: "Settings"} as const;

function PageLinks({ pages }: { pages: typeof settingsPages | typeof appPages }) {
  return <>{Object.entries(pages).map(([key, label]) => {
    const view = key as keyof typeof appPages | keyof typeof settingsPages;
    return (`).replace('>{view[0]!.toUpperCase() + view.slice(1)}</a>\n  ))}</>;','>{label}</a>\n    );\n  })}</>;').replace('title="Settings, providers and suggestions"','title="App menu"').replace('<SettingsLinks /></nav>','<PageLinks pages={appPages} /></nav>').replace('(["settings", "providers", "suggestions"].includes(current.view))','current.view in settingsPages').replace('<SettingsLinks /></nav>','<PageLinks pages={settingsPages} /></nav>').replace(/        <path d="M10 2h4[^\n]+/,`        <path d="M10 2h4l.6 2.3 1.7.7 2.1-1.2 2.8 2.8L20 8.7l.7 1.7L23 11v3l-2.3.6-.7 1.7 1.2 2.1-2.8 2.8-2.1-1.2-1.7.7L14 23h-4l-.6-2.3-1.7-.7-2.1 1.2-2.8-2.8L4 16.3l-.7-1.7L1 14v-3l2.3-.6L4 8.7 2.8 6.6l2.8-2.8L7.7 5l1.7-.7Z" />`));
update('ui/style.css',s=>s.replace('.session-item .status::before { vertical-align: top; }',`.session-item:is(.waiting,.interrupted,.running) .status { width: auto; font-size: var(--text-xs); height: auto; line-height: 1.2; color: var(--warn); }
.session-item:is(.waiting,.interrupted,.running) .status::before { display: none; }
.session-item .touch-meta { display: none; }`).replace('.session-item:has(.delete-confirm) .sidebar-edit','#sidebar .session-item:has(.delete-confirm) .sidebar-edit').replace('@media (hover: none) {\n  .session-item .when',`@media (hover: none) {
  .session-item.current { flex-wrap: wrap; }
  .session-item.current .touch-meta { display: block; flex-basis: 100%; font-size: var(--text-xs); color: var(--muted); overflow-wrap: anywhere; }
  .session-item .when`));
update('ui/components/sidebar.tsx',s=>s.replace('        <span class="status" title={words}>{words}</span>',`        <span class="status" title={words}>{state === "waiting" || state === "interrupted" || state === "running"
          ? <><span aria-hidden="true">{state === "running" ? "▶" : "!"}</span><span class="stamp-full">{words}</span></> : words}</span>`).replace('      {problem && (',`      {current && <span class="touch-meta" aria-hidden="true">{words} · {entry.model} · {stamp}{entry.live?.writing && " · changed files"}</span>}
      {problem && (`));
for(const f of readdirSync('test').filter(f=>/^ui.*\.test\.ts$/.test(f)))update('test/'+f,s=>{
 if(!s.includes('page.locator("#app-menu")'))return s;
 return 'import { openSettingsPage } from "./settings-navigation.ts";\n'+s.replace(/  await page.getByRole\("button", \{ name: "App menu" \}\).click\(\);\n  await page.locator\("#app-menu"\).getByRole\("link", \{ name: "(Settings|Suggestions|Providers)" \}\).click\(\);/g,'  await openSettingsPage(page, "$1");');
});
update('test/ui-layout.test.ts',s=>s.replace('    await (kind === "session" ? row', '    await (kind === "session" ? row : page.locator("#sidebar .folder-head").first()).hover();\n    await (kind === "session" ? row').replace(/^( +)await row.getByRole\("button", \{ name: "(Unpin|Pin|Rename) session"/gm,'$1await row.hover();\n$1await row.getByRole("button", { name: "$2 session"'));
update('test/ui-sidebar.test.ts',s=>s.replace('    await item.locator(".delete-session")','    await item.hover();\n    await item.locator(".delete-session")').replaceAll('  await button.click();','  await folder.locator(".folder-head").hover();\n  await button.click();').replace('  await item(shown).getByRole','  await item(shown).hover();\n  await item(shown).getByRole').replace('  expect(await item(past).locator(".item-model")',`  expect((await item(past).boundingBox())!.height).toBeLessThanOrEqual(36);
  expect(await page.locator("#sidebar .sidebar-footer a").count()).toBe(0);
  const gear = page.getByRole("button", { name: "App menu" });
  await gear.press("Enter");
  await page.locator("#app-menu").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#app-menu").waitFor({ state: "hidden" });
  expect(await item(past).locator(".item-model")`));
