/**
 * The tool set's order (ADR-0006): every family a session can have, in the order the model is sent them, for a
 * new session and the same session continued. Sent in this order by the version before the tool registry
 * (tools/registry.ts); a change here changes what every cached prefix starts with.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "@mariozechner/pi-ai";
import { setCredential } from "../src/credentials.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { loadSettings, type ToolInterface } from "../src/settings.ts";

let root: string;
let work: string;
const sessions: Session[] = [];
const saved = { home: process.env.QM_HOME };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-tool-order-"));
  work = join(root, "work");
  mkdirSync(join(work, ".quartermaster", "workflows"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  writeFileSync(join(work, "tsconfig.json"), "{}");
  writeFileSync(join(work, ".quartermaster", "workflows", "feature.md"), "---\ndescription: One stage\n---\n\n## build\n\nBuild it.\n");
});

afterEach(() => {
  for (const s of sessions.splice(0)) if (!s.ended) s.end("user_exit");
  process.env.QM_HOME = saved.home;
  if (saved.home === undefined) delete process.env.QM_HOME;
  rmSync(root, { recursive: true, force: true });
});

const extensionTool = (name: string, core: boolean, readOnly: boolean) => ({
  name, label: name, description: `The ${name} tool.`, parameters: Type.Object({}), readOnly, by: "fixture", core, source: "fixture",
  execute: async () => ({ content: [{ type: "text" as const, text: name }], details: {} }),
});

async function start(toolInterface: ToolInterface, continuing?: Session) {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({
    tools: { interface: toolInterface, result_search: true, core: ["tasks", "stamp"], lookup: ["ls"] },
    browser: { origins: ["http://localhost:3000"] },
  }));
  const id = continuing?.record.sessionId ?? newSessionId();
  const extensions = { ...noExtensions(id), tools: [extensionTool("stamp", true, false), extensionTool("greet", false, true)] };
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: "yolo",
    onEvent: () => {},
    extensions: extensions as never,
    settings: loadSettings(work),
    ...(continuing ? { continuing: readEvents(continuing.record.path) } : {}),
  });
  sessions.push(s);
  return s;
}

const sentNames = (s: Session) =>
  (readEvents(s.record.path).find((event) => event.type === "session_start")!.tools as { name: string }[]).map((tool) => tool.name);
const definitions = (s: Session) => readEvents(s.record.path).find((event) => event.type === "session_start")!.tools;

const ORDER: Record<string, string[]> = {
  default: ["read", "write", "edit", "shell", "grep", "find", "job", "result_search", "stamp", "tool_search", "use_tool", "definition", "references", "diagnostics", "rename", "browser", "web_search", "delegate", "stage_done"],
  compact: ["read", "write", "edit", "shell", "grep", "find", "job", "result_search", "stamp", "tool_search", "use_tool", "definition", "references", "diagnostics", "rename", "browser", "web_search", "delegate", "stage_done"],
  file: ["file", "shell", "grep", "find", "job", "result_search", "stamp", "tool_search", "use_tool", "definition", "references", "diagnostics", "rename", "browser", "web_search", "delegate", "stage_done"],
};

for (const toolInterface of ["default", "compact", "file"] as const) {
  test(`every tool family, in the order sent (${toolInterface} interface), and the same when continued`, async () => {
    const first = await start(toolInterface);
    expect(sentNames(first)).toEqual(ORDER[toolInterface]!);
    const written = definitions(first);
    first.end("user_exit");
    const again = await start(toolInterface, first);
    // A continued session sends its recorded definitions byte for byte, in their recorded order.
    expect((again as unknown as { tools: { name: string; description: string; parameters: unknown }[] }).tools
      .map(({ name, description, parameters }) => ({ name, description, parameters }))).toEqual(JSON.parse(JSON.stringify(written)));
  }, 30_000);
}
