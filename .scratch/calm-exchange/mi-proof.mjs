import {sub,add} from './sub.mjs';
const idx='src/memory/index.ts';
sub(idx,'forces a byte check of the requested memory. Returns a notice for each','forces a byte check of the requested memory. verifyFiles also checks all\n   * potential incoming conflicts and propagates I/O failures. Returns a notice for each');
sub(idx,'options: { filesOnly?: boolean; checkId?: string } = {}','options: { filesOnly?: boolean; checkId?: string; verifyFiles?: boolean } = {}');
sub(idx,'this.refreshDir(dir, layer, options.checkId);','this.refreshDir(dir, layer, options.checkId, options.verifyFiles);');
sub(idx,'private refreshDir(dir: string, layer: MemoryLayer, checkId?: string): void','private refreshDir(dir: string, layer: MemoryLayer, checkId?: string, verifyFiles = false): void');
sub(idx,'    for (const file of memoryFilesIn(dir)) {','    for (const file of memoryFilesIn(dir, verifyFiles)) {');
sub(idx,'      if (row && row.id !== checkId && row.size === file.size && row.mtime === file.mtimeMs && row.ctime === file.ctimeMs) continue;',`      const unchanged = row && row.size === file.size && row.mtime === file.mtimeMs && row.ctime === file.ctimeMs;
      if (!verifyFiles && unchanged && row.id !== checkId) continue;`);
sub(idx,'      } catch {\n        if (row) this.remove(row.rowid);', '      } catch (error) {\n        if (verifyFiles) throw error;\n        if (row) this.remove(row.rowid);');
sub(idx,'      if (row && row.hash === sha256(text)) {','      if (row && row.hash === sha256(text)) {\n        if (unchanged) continue;');
const files='src/memory/files.ts';
sub(files,'export function memoryFilesIn(dir: string):','export function memoryFilesIn(dir: string, strict = false):');
sub(files,'    names = readdirSync(dir);\n  } catch {','    names = readdirSync(dir);\n  } catch (error) {\n    if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;');
sub(files,'    } catch {\n      // Gone since the folder was listed.', '    } catch (error) {\n      if (strict) throw error;\n      // Gone since the folder was listed.');
const p='src/memory/session.ts';
sub(p,'index.refresh(this.cwd)).notices','index.refresh(this.cwd, { verifyFiles: this.integrity })).notices');
sub(p,'if (this.integrity) index.refresh(this.cwd, { filesOnly: true });', 'if (this.integrity) index.refresh(this.cwd, { filesOnly: true, verifyFiles: true });');
sub('src/handoff.ts','      if (!drafting && goal === undefined && event.by !== "memory" && (event.by !== "quartermaster" || event.notice === "workflow")) {\n        const text = event.notice === "workflow" && typeof event.typed === "string" ? event.typed : contentText(event.message);',`      // Recall, extension prompts and operational notices may precede the developer.
      const workflowRequest = event.notice === "workflow" && typeof event.typed === "string" ? event.typed.trim() : "";
      if (!drafting && goal === undefined && (!event.by || event.by === "developer" || workflowRequest)) {
        const text = workflowRequest || contentText(event.message);`);
sub('src/handoff.ts','fill. A section with nothing in it is its heading alone.', 'fill. The built-in template labels reports separately from successful calls.');
sub('test/handoff-failures.test.ts','const events = [user("memory guess", { by: "memory" }), user("stage text",', 'const events = [user("memory guess", { by: "memory" }), user("check failed", { by: "quartermaster", notice: "workflow" }), user("stage text",');
sub('test/memory-integrity.test.ts','expect(untrusted.get("quokka")).toMatchObject({ marks: ["needs local verification"] });','expect(untrusted.get("quokka")?.marks).toContain("needs local verification");');
sub('test/memory-integrity.test.ts','expect(next.get("quokka")).toMatchObject({ marks: ["needs local verification"] });','expect(next.get("quokka")?.marks).toContain("needs local verification");');
add('docs/memory-integrity.md',`\nIntegrity mode checks the content of in-scope memory files to find incoming conflicts before automatic recall. This trades additional local I/O for freshness; it does not rescan session logs on every turn. A missing memory directory is normal. An unreadable directory or file prevents automatic use rather than silently discarding potential conflicts.\n`);
