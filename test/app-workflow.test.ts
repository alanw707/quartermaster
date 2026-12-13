import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const { jobs } = Bun.YAML.parse(readFileSync(new URL("../.github/workflows/app.yml", import.meta.url), "utf8")) as any;
const steps = (job: any) => JSON.stringify(job.steps);

test("failed smoke and publish jobs can reuse the exact successful Windows build", () => {
  expect(steps(jobs.build)).toContain("bun run build:app");
  expect(steps(jobs.build)).not.toContain("check-desktop-studio");
  const upload = jobs.build.steps.find((s: any) => s.uses?.startsWith("actions/upload-artifact"));
  expect(upload.with.name).toBe("quartermaster-windows");
  expect(jobs.smoke.needs).toBe("build");
  for (const job of [jobs.smoke, jobs.publish]) {
    expect(steps(job)).not.toContain("build:app");
    const download = job.steps.find((s: any) => s.uses?.startsWith("actions/download-artifact"));
    expect(download.with.name).toBe(upload.with.name);
    expect(steps(job)).toContain("needs.build.outputs.manifest");
    expect(steps(job)).toContain("unpack-desktop.ps1");
  }
  expect(steps(jobs.smoke)).toContain("check-desktop-studio");
  expect(jobs.publish.needs).toEqual(["build", "smoke"]);
  expect(jobs.publish.if).toContain("refs/tags/v");
  expect(jobs.publish.if).toContain("needs.smoke.result == 'success'");
  expect(steps(jobs.publish)).toContain("npm:stage portable");
  for (const job of [jobs.build, jobs.smoke]) expect(job.permissions).toEqual({ contents: "read" });
});
