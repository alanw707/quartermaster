import {sub} from './sub.mjs';
const p='src/memory/session.ts';
sub(p,'import { hashFiles,','import { integrityIssues } from "./integrity.ts";\nimport { hashFiles,');
sub(p,'function stillCurrent(match: Match)', 'function stillCurrent(match: IndexedDoc)');
sub(p,'  recall: boolean;','  integrity?: boolean;\n  recall: boolean;');
sub(p,'  private readonly recallEnabled:', '  private readonly integrity: boolean;\n  private readonly recallEnabled:');
sub(p,'    this.recallEnabled = options.recall;', '    this.integrity = options.integrity === true;\n    this.recallEnabled = options.recall;');
sub(p,`    const docs = this.withIndex((index) => index.listed(this.cwd, now));
    return memoryPromptText(pinsOnly ? docs.filter(doc => doc.pinned) : docs, this.flags(docs, now));`, `    const docs = this.withIndex((index) => index.listed(this.cwd, now));
    const flags = this.flags(docs, now);
    const candidates = pinsOnly ? docs.filter(doc => doc.pinned) : docs;
    return memoryPromptText(this.integrity ? candidates.filter(doc => this.eligible(doc, flags, now)) : candidates, flags);
  }

  private eligible(doc: IndexedDoc, flags: FlagsByPath | undefined, now = new Date()): boolean {
    return integrityIssues(doc, flags?.get(doc.path), now, this.home).length === 0 && stillCurrent(doc);
  }

  private warnings(doc: IndexedDoc, flags: MemoryFlags | undefined, now: Date): string[] {
    return this.integrity ? integrityIssues(doc, flags, now, this.home) : marksOf(flags);`);
sub(p,`      const matches = index.search(text, { cwd: this.cwd, kind: "memory", limit: 50, now })
        // Eligibility is relevance alone; strength only orders what is eligible.
        .filter((match) => match.relevance >= RECALL_THRESHOLD && !this.seen.has(match.id))
        .slice(0, this.recallCount)
        .filter(stillCurrent);
      if (!matches.length) return undefined;
      const flags = this.flags(matches, now, index);`, `      const candidates = index.search(text, { cwd: this.cwd, kind: "memory", limit: 50, now })
        .filter((match) => match.relevance >= RECALL_THRESHOLD && !this.seen.has(match.id));
      if (!candidates.length) return undefined;
      // Apply policy before the result limit: a strong but rejected note must not
      // displace a lower-ranked verified one. Keep default-mode work bounded.
      const shortlist = this.integrity ? candidates : candidates.slice(0, this.recallCount).filter(stillCurrent);
      const flags = this.flags(shortlist, now, index);
      const matches = this.integrity ? shortlist.filter(doc => this.eligible(doc, flags, now)).slice(0, this.recallCount) : shortlist;
      if (!matches.length) return undefined;`);
sub(p,`      const flags = flagsOf(matches, now, index.conflictSources(this.cwd, now));
      return matches.map((match) => ({ ...match, ...ref(match, flags) }));`, `      const flags = this.flags(matches, now, index);
      return matches.map(match => {
        const marks = this.warnings(match, flags?.get(match.path), now);
        return marks.length ? { ...match, marks } : match;
      });`);
sub(p,`      const flags = flagsOf([found.doc], now, index.conflictSources(this.cwd, now));
      const marks = marksOf(flags.get(found.doc.path));`,`      const flags = this.flags([found.doc], now, index);
      const marks = this.warnings(found.doc, flags?.get(found.doc.path), now);`);
sub('prompts/HANDOFF.md','What has been done and found, with enough detail not to redo it.', 'Separate observed results from reports. Cite the check, file or artifact for consequential claims. A memory or earlier Handoff is a lead, not verification. Prefer current evidence and put untested explanations under Open questions.');
sub('prompts/HANDOFF.md','Each decision taken and why, so it is not reopened.', 'Distinguish developer decisions from suggestions. Record why and what new evidence would change them.');
sub('prompts/HANDOFF.md','What is still unknown or waiting on the developer.', 'Label hypotheses, contradictions and outstanding approvals. Give the next check that could disprove each hypothesis.');
sub('prompts/HANDOFF-RULES.md','{{doneSoFar}}','Last assistant report (unverified; recheck before relying on it):\n{{doneSoFar}}');
sub('prompts/HANDOFF-RULES.md','{{files}}','Successful write or edit calls (not proof of correctness):\n{{files}}');
sub('src/handoff.ts','      if (!drafting && goal === undefined) {','      if (!drafting && goal === undefined && event.by !== "memory" && event.by !== "quartermaster") {');
sub('src/tools/memory.ts','`kind: handoff`, `description: \x24{doc.description}`','`kind: handoff`, `description: \x24{doc.description}`, "Historical report, not verification. Recheck against current evidence."');
