import { compareEfficiency } from "../src/eval/efficiency.ts";

const [before, after, minimum = "0.40"] = Bun.argv.slice(2);
try {
  if (!before || !after) throw new Error("Usage: bun scripts/efficiency.ts baseline/run.json candidate/run.json [minimum-output-reduction]");
  const result = compareEfficiency(await Bun.file(before).json(), await Bun.file(after).json(), Number(minimum));
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
} catch (error) {
  console.error("Inconclusive:", error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
