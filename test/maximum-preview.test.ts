import { expect, test } from "bun:test";
import { choose } from "../src/context/preview.ts";

function show(rules: string[], options: { toolName: string; text: string; args: object }) {
  const { text, toolName, args } = options;
  const result = choose({ toolName, args, content: [{ type: "text", text }], details: { exitCode: 0 },
    cap: 30000, isError: false, stored: { path: "outputs/full.txt", chars: text.length, sha256: "hash" } }, rules);
  return { text: result.content.map(b => b.type === "text" ? b.text : "").join(""), rule: result.shown.rule };
}

test("Maximum previews shorter shell, job, read and search outputs without changing old rules", () => {
  const run = (toolName: string, text: string, args: object = { command: "git log" }) => {
    const options = { toolName, text, args };
    expect(show(["shell-preview", "adaptive"], options).text).toBe(text);
    return show(["shell-preview", "maximum-adaptive"], options);
  };
  const lines = "progress record\n".repeat(220);
  const shell = "Exit code: 0\n\n" + lines;
  expect(run("shell", shell).text).toContain("omitted");
  expect(run("shell", shell, { command: "git log", head: 5 }).text).toBe(shell);
  const job = "Job 2 (git log): exit code 0 after 10 s.\n\n" + lines;
  expect(run("job", job, { id: 2 }).text).toContain("omitted");
  expect(run("job", job.replace("exit code 0", "still running"), { id: 2 }).rule).toBe("whole");
  expect(run("job", job + "[stderr]", { id: 2 }).rule).toBe("whole");
  const file = "export function sample() {}\n".repeat(450);
  expect(run("read", file, { path: "test.ts" }).text).toContain("[Outline");
  expect(run("read", file, { path: "test.ts", limit: 450 }).text).toBe(file);
  expect(run("grep", lines.repeat(2), { pattern: "progress" }).text.length).toBeLessThan(4000);
});
