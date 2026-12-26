import {sub,add} from './sub.mjs';
const api='src/serve/extensible-api.ts';
sub(api,'import { localDay } from "../memory/files.ts";\n','');
sub(api,'import { projectMemoryDir, userMemoryDir,','import { localDay, projectMemoryDir, userMemoryDir,');
sub(api,'    const id = String(body.id);\n      return json(\n        shownMemory(',`    const id = String(body.id);
      const expected = action === "verify" && loadSettings(cwd).settings.memory.integrity ? String(body.hash ?? "") : undefined;
      return json(
        shownMemory(`);
sub(api,'verifyMemory(layer, id, cwd, new Date(), loadSettings(cwd).settings.memory.integrity ? String(body.hash ?? "") : undefined)','verifyMemory(layer, id, cwd, new Date(), expected)');
const p='src/memory/session.ts';
sub(p,'    const flags = memoryFlags(docs as (T & { layer: "user" | "project" })[], new Map(), now, sources);',`    const memories = docs.filter((doc): doc is T & { layer: "user" | "project" } => doc.kind === "memory" && !!doc.layer);
    const flags = memoryFlags(memories, new Map(), now, sources);`);
sub(p,`    for (const doc of docs) {
      if (!doc.layer || integrityIssues(doc, flags.get(doc.path), now, this.home).length || !stillCurrent(doc)) continue;
      const note = { ...doc, layer: doc.layer };
      if (note.files.length && staleReasons(note, hashFiles([note]), now).length) continue;`,`    for (const doc of memories) {
      if (integrityIssues(doc, flags.get(doc.path), now, this.home).length || !stillCurrent(doc)) continue;
      if (doc.files.length && staleReasons(doc, hashFiles([doc]), now).length) continue;`);
sub(p,'// Recall is on the message path. Check only the selected descriptions against\n// their source bytes. Explicit search refreshes the folders for new decisions.', '// Compare the bytes of a selected note even if the file metadata is unchanged.');
sub('src/runner.ts','With \x60retro.autoApply\x60, each is accepted at','With \x60retro.autoApply\x60 and integrity off, each is accepted at');
sub('test/ui-memory-provenance.test.ts','  await row.getByRole("button", { name: "Verify", exact: true }).click();',`  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await row.getByLabel("Use through (optional)").fill("2099-12-31");
  await row.getByRole("button", { name: "Save", exact: true }).click();
  await row.getByText("(until 2099-12-31)").waitFor({ timeout: 5000 });
  expect(readFileSync(projectFile(id), "utf8")).not.toMatch(/^(approved|verified):/m);
  await row.getByRole("button", { name: "Verify", exact: true }).click();`);
add('docs/adr/0015-memory-is-files-the-index-is-derived-retrieval-is-recorded.md',`
## Optional local verification

[Memory Integrity](../memory-integrity.md) is a personal policy. Only the user's setting can enable or disable it. When enabled, local verification receipts under the Quartermaster home restrict automatic injection; the receipt stores a hash, not the memory text. Losing the receipt requires another Verify. An earlier approval, agent-supplied dates or high retrieval strength cannot replace it. Explicit inspection remains available with warnings, and retrospective proposals stay pending. The recorded prompt and retrieval events, not today's receipt, remain the source for replay.
`);
