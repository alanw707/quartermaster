import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import { sha256 } from "../requests.ts";
import { discoverWorkflows } from "../workflows/file.ts";
import { blankPlan, type Plan } from "../studio.ts";
import { validate } from "../plan-run.ts";

/**
 * The app's side of Plan Runs (`src/plan-run.ts` is the engine): the template library, saving a template,
 * and the plan check the API applies before a plan is saved or started.
 */
export { validate };

const folder = () => join(qmHome(), "desktop-templates");
export function library(cwd?: string) {
  const root = folder();
  const saved: Plan[] = [];
  const warnings: string[] = [];
  if (existsSync(root))
    for (const name of readdirSync(root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      try {
        saved.push(validate(JSON.parse(readFileSync(join(root, name), "utf8")), true));
      } catch {
        warnings.push("A saved template could not be opened.");
      }
    }
  const found = cwd ? discoverWorkflows(cwd) : { workflows: [], notices: [] };
  const project = found.workflows.map((w) => ({
    ...blankPlan("workflow"),
    name: w.name,
    description: w.description,
    steps: w.stages.map((s, i) => ({
      ...s,
      instructions: [!i && w.preamble, s.instructions].filter(Boolean).join("\n\n"),
      jobs: [],
      retries: 0,
    })),
  }));
  return { saved, project, warnings: [...warnings, ...found.notices] };
}

export function saveTemplate(plan: Plan, replace: boolean) {
  validate(plan, true);
  const root = folder();
  mkdirSync(root, { recursive: true });
  const target = join(root, sha256(plan.name.trim().toLowerCase()).replace("sha256:", "") + ".json");
  if (!replace && existsSync(target))
    throw new Error("A template with that name exists. Choose another name or replace the saved copy.");
  const temp = join(root, crypto.randomUUID() + ".tmp");
  writeFileSync(temp, JSON.stringify(plan), { flag: "wx" });
  renameSync(temp, target);
}

