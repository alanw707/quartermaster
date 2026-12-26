import {sub,add} from './sub.mjs';
const v='ui/views/settings-extensible.tsx';
sub(v,`        void onSave({ description, expires: expires || null, type, tags: tags.split(",").map((t: string) => t.trim()).filter(Boolean), body, files: files.split(",").map((f: string) => f.trim()).filter(Boolean) }).catch(() => {});`,`        // An expiry-only change is not an endorsement of the text. In particular
        // it must not clear a conflict or refresh a stale reference hash.
        const changes: Record<string, unknown> = {};
        if (description !== m.description) changes.description = description;
        if (type !== m.type) changes.type = type;
        if (expires !== (m.expires ?? "")) changes.expires = expires || null;
        if (body !== m.body) changes.body = body;
        if (tags !== m.tags.join(", ")) changes.tags = tags.split(",").map((t: string) => t.trim()).filter(Boolean);
        if (files !== m.files.map((file: any) => file.path).join(", ")) changes.files = files.split(",").map((f: string) => f.trim()).filter(Boolean);
        void onSave(changes).catch(() => {});`);
const api='src/serve/extensible-api.ts';
sub(api,'import { hashFiles, memoryFlags,','import { localDay } from "../memory/files.ts";\nimport { hashFiles, memoryFlags,');
sub(api,'  const flags = memoryFlags(memories, hashFiles(memories), now);','  const today = localDay(now);\n  const flags = memoryFlags(memories, hashFiles(memories), now, memories.filter(m => !m.expires || m.expires >= today));');
sub('src/tools/memory.ts',', "Historical report, not verification. Recheck against current evidence."',', "evidence: historical report"');
for(const file of ['memory_search','memory_get','short/memory_search','short/memory_get']){
 const p='prompts/tools/'+file+'.md';
 add(p,'Treat earlier reports as leads, not proof. Prefer current evidence.\n');
}
sub('src/handoff.ts','      if (!drafting && goal === undefined && event.by !== "memory" && event.by !== "quartermaster") {',`      if (!drafting && goal === undefined && event.by !== "memory" && (event.by !== "quartermaster" || event.notice === "workflow")) {`);
sub('src/handoff.ts','        const text = contentText(event.message);\n        // A session started','        const text = event.notice === "workflow" && typeof event.typed === "string" ? event.typed : contentText(event.message);\n        // A session started');
sub('test/handoff-failures.test.ts','  test("keeps evidence labels',`  test("keeps a developer workflow request, not a preceding recall, as the goal", () => {
    const events = [user("memory guess", { by: "memory" }), user("stage text", { by: "quartermaster", notice: "workflow", typed: "/workflow fix repair the build" })];
    expect(ruleBuiltHandoff(events as unknown as SessionEvent[])).toStartWith("## Goal\\n/workflow fix repair the build\\n");
  });

  test("keeps evidence labels`);
const p='src/memory/session.ts';
sub(p,`    const docs = this.withIndex((index) => index.listed(this.cwd, now));
    const flags = this.flags(docs, now);
    const candidates = pinsOnly ? docs.filter(doc => doc.pinned) : docs;
    return memoryPromptText(this.integrity ? candidates.filter(doc => this.eligible(doc, flags, now)) : candidates, flags);`, `    return this.withIndex(index => {
      const docs = index.listed(this.cwd, now);
      const candidates = pinsOnly ? docs.filter(doc => doc.pinned) : docs;
      if (this.integrity) return memoryPromptText(this.trusted(candidates, index, now));
      return memoryPromptText(candidates, this.flags(docs, now));
    });`);
sub(p,`  private eligible(doc: IndexedDoc, flags: FlagsByPath | undefined, now = new Date()): boolean {
    return integrityIssues(doc, flags?.get(doc.path), now, this.home).length === 0 && stillCurrent(doc);
  }`,`  private trusted<T extends IndexedDoc>(docs: T[], index: MemoryIndex, now = new Date(), limit = Infinity): T[] {
    if (!docs.length) return [];
    const accepted: T[] = [];
    // Reject unreviewed notes before doing any I/O on the files they name.
    const sources = index.conflictSources(this.cwd, now);
    const flags = memoryFlags(docs as (T & { layer: "user" | "project" })[], new Map(), now, sources);
    for (const doc of docs) {
      if (!doc.layer || integrityIssues(doc, flags.get(doc.path), now, this.home).length || !stillCurrent(doc)) continue;
      const note = { ...doc, layer: doc.layer };
      if (note.files.length && staleReasons(note, hashFiles([note]), now).length) continue;
      accepted.push(doc);
      if (accepted.length === limit) break;
    }
    return accepted;
  }`);
sub(p,'import { hashFiles, marksOf, memoryFlags,','import { hashFiles, marksOf, memoryFlags, staleReasons,');
sub(p,'      const candidates = index.search(text, { cwd: this.cwd, kind: "memory", limit: 50, now })',`      if (this.integrity) index.refresh(this.cwd, { filesOnly: true });
      const candidates = index.search(text, { cwd: this.cwd, kind: "memory", limit: this.integrity ? 100 : 50, now })`);
sub(p,`      const shortlist = this.integrity ? candidates : candidates.slice(0, this.recallCount).filter(stillCurrent);
      const flags = this.flags(shortlist, now, index);
      const matches = this.integrity ? shortlist.filter(doc => this.eligible(doc, flags, now)).slice(0, this.recallCount) : shortlist;`, `      const matches = this.integrity ? this.trusted(candidates, index, now, this.recallCount) : candidates.slice(0, this.recallCount).filter(stillCurrent);
      const flags = this.integrity ? undefined : this.flags(matches, now, index);`);
add('test/memory-integrity.test.ts',`
test("new incoming conflicts apply before the next recall; expired ones no longer block it", () => {
  note("quokka");
  verify("quokka");
  const current = memory();
  note("challenge", 'conflict: {"with":"quokka","why":"recheck"}\\nexpires: 2026-12-15\\n');
  expect(current.recall("quokka deployment checklist", now)).toBeUndefined();
  expect(current.recall("quokka deployment checklist", new Date(2026, 11, 16))?.memories[0]?.id).toBe("quokka");
});
`);
