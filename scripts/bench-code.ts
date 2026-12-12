/** bun scripts/bench-code.ts. Fresh TS server per sample. Reuse OS caches. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { typescriptAdapter } from "../src/code/typescript.ts";
import { applyEdits } from "../src/code/adapter.ts";
import { grepTool } from "../src/tools/grep.ts";
import { sandbox } from "../test/harness.ts";

const samples = Number(process.argv[2] ?? 5);
const line = 'import { stockCount } from "./store";\nexport const result = stockCount + 1;\n';
const comment = "// Keep this developer comment.\n";
for (const count of [32, 512]) {
  const box = sandbox();
  const write = (file: string, text: string) => writeFileSync(join(box.work, file), text);
  try {
    write("tsconfig.json", JSON.stringify({ compilerOptions: { noEmit: true, types: [] }, include: ["*.ts"] }));
    write("store.ts", "export const stockCount = 42;\n");
    for (let i = 0; i < count; i++) write("use-" + i + ".ts", line);
    const grep = grepTool({ cwd: box.work, outputCap: 500_000 });
    for (let n = 0; n < samples; n++) {
      write("use-0.ts", line);
      const ts = typescriptAdapter(box.work)!;
      const refs = () => ts.references("store.ts", 1, 16);
      const time = async <T>(run: () => Promise<T>) => {
        const start = performance.now();
        const value = await run();
        return { ms: Math.round((performance.now() - start) * 10) / 10, value };
      };
      try {
        const text = await time(() => grep.execute("search", { pattern: "stockCount" }));
        assert.equal(text.value.details.matches, 2 * count + 1);
        const cold = await time(refs);
        const warm = await time(refs);
        for (const r of [cold, warm]) assert.equal(r.value.length, 2 * count + 1);
        write("use-0.ts", comment + line);
        const update = await time(refs);
        const moved = update.value.filter(r => r.file.endsWith("use-0.ts")).map(r => r.start.line).sort();
        const rename = await time(() => ts.rename("store.ts", 1, 16, "availableCount"));
        const edits = rename.value.find(r => r.file.endsWith("use-0.ts"))!.edits;
        const safe = applyEdits(comment + line, edits) === comment + line.replaceAll("stockCount", "availableCount");
        console.log(JSON.stringify({ count, n, grep: text.ms, cold: cold.ms, warm: warm.ms, update: update.ms, rename: rename.ms, fresh: moved.join() === "2,3", safe }));
        if (!safe || moved.join() !== "2,3") process.exitCode = 1;
      } finally {
        await ts.stop();
      }
    }
  } finally {
    box.cleanup();
  }
}
