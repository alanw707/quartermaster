import {sub} from './sub.mjs';
const p='src/settings.ts';
sub(p,'memory: { recall: boolean; recallCount: number };','memory: { recall: boolean; recallCount: number; integrity: boolean };');
sub(p,'memory: { recall: true, recallCount: 3 },','memory: { recall: true, recallCount: 3, integrity: false },');
sub(p,'    recallCount: positiveInteger,','    recallCount: positiveInteger,\n    integrity: boolean,');
sub(p,'          if (source === "project" && path === "desktop.autoCollapseOutput")',`          if (source === "project" && path === "memory.integrity") {
            notices.push("Ignored project memory.integrity. Choose Memory Integrity in your user settings.");
            continue;
          }
          if (source === "project" && path === "desktop.autoCollapseOutput")`);
sub('src/serve/settings-api.ts','    if (!clear && layer === "project" && key === "desktop.autoCollapseOutput")',`    if (!clear && layer === "project" && key === "memory.integrity") throw new ApiError(400, "Choose Memory Integrity in your user settings.");
    if (!clear && layer === "project" && key === "desktop.autoCollapseOutput")`);
sub('src/runner.ts','if (this.settings.settings.retro.autoApply && recorded.length > 0)', 'if (this.settings.settings.retro.autoApply && !this.settings.settings.memory.integrity && recorded.length > 0)');
const ui='ui/views/settings.tsx';
sub(ui,'"memory.recall": "Recall memories",','"memory.integrity": "Memory Integrity", "memory.recall": "Recall memories",');
sub(ui,'const personal = row.key === "models.auto"','const personal = row.key === "memory.integrity" || row.key === "models.auto"');
sub(ui,'        {row.key === "adaptiveThinking"',`        {row.key === "memory.integrity" && <p class="setting-help">Only automatically use locally verified, current memories without conflicts. Verify notes in Memory. Proposals require review, even with auto-apply on. Start a new session to apply.</p>}
        {row.key === "adaptiveThinking"`);
const edit='src/memory/edit.ts';
sub(edit,'import { rehashed }',`import { recordVerification } from "./integrity.ts";
import { sha256 } from "../requests.ts";
import { rehashed }`);
sub(edit,`export function verifyMemory(layer: MemoryLayer, id: string, cwd: string | undefined, now = new Date()): Memory {
  const memory = readMemory(layer, id, cwd);
  writeMemoryFile(memory.path, confirmed(memory, localDay(now)), rawFields(memory.path));`, `export function verifyMemory(layer: MemoryLayer, id: string, cwd: string | undefined, now = new Date(), expectedHash?: string): Memory {
  const memory = readMemory(layer, id, cwd);
  if (expectedHash !== undefined && expectedHash !== memory.hash) throw new MemoryEditError("Memory changed. Reload and review it before verifying.", 409);
  const hash = writeMemoryFile(memory.path, confirmed(memory, localDay(now)), rawFields(memory.path));
  if (expectedHash !== undefined) recordVerification(memory.path, hash);`);
sub(edit,'extra: Record<string, unknown>): void {\n  mkdirSync(dirname(path)', 'extra: Record<string, unknown>): string {\n  mkdirSync(dirname(path)');
sub(edit,`  writeFileSync(temporary, memoryFileText(memory, extra));
  renameSync(temporary, path);`,`  const text = memoryFileText(memory, extra);
  writeFileSync(temporary, text);
  renameSync(temporary, path);
  return sha256(text);`);
const api='src/serve/extensible-api.ts';
sub(api,'import { hashFiles, memoryFlags,','import { integrityIssues } from "../memory/integrity.ts";\nimport { hashFiles, memoryFlags,');
sub(api,'  const flags = memoryFlags(memories, hashFiles(memories), new Date());',`  const now = new Date();
  const integrity = loadSettings(cwd).settings.memory.integrity;
  const flags = memoryFlags(memories, hashFiles(memories), now);`);
sub(api,'    memories: memories.map((memory) => shownMemory(memory, flags.get(memory.path), uses.get(memory.id) ?? [])),',`    memories: memories.map((memory) => ({
      ...shownMemory(memory, flags.get(memory.path), uses.get(memory.id) ?? []),
      ...(integrity ? { hash: memory.hash, withheld: integrityIssues(memory, flags.get(memory.path), now) } : {}),
    })),`);
sub(api,'action === "verify" ? verifyMemory(layer, id, cwd)', 'action === "verify" ? verifyMemory(layer, id, cwd, new Date(), loadSettings(cwd).settings.memory.integrity ? String(body.hash ?? "") : undefined)');
const view='ui/views/settings-extensible.tsx';
sub(view,'      <MemoryProvenance memory={m} />',`      <MemoryProvenance memory={m} />
      {m.withheld && <p class="facts">{m.withheld.length ? "Automatic use withheld: " + m.withheld.join("; ") : "Eligible for automatic use"}</p>}`);
sub(view,'call("/api/memory/verify", target)', 'call("/api/memory/verify", { ...target, hash: m.hash }).catch(() => {})');
sub(view,'  const [tags, setTags] = useState(m.tags.join', '  const [expires, setExpires] = useState(m.expires ?? "");\n  const [tags, setTags] = useState(m.tags.join');
sub(view,'void onSave({ description, type, tags:', 'void onSave({ description, expires: expires || null, type, tags:');
sub(view,'        <label for={`files-${m.id}`}>Files it is about</label>',`        <label for={\x60expires-\x24{m.id}\x60}>Use through (optional)</label>
        <input id={\x60expires-\x24{m.id}\x60} type="date" value={expires} onInput={event => setExpires(event.currentTarget.value)} />
      </p>
      <p class="field">
        <label for={\x60files-\x24{m.id}\x60}>Files it is about</label>`);
