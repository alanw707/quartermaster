/**
 * What a session runs on (session-facts.ts): a continued session keeps its record's choices, a new one takes
 * its options' and then its settings'. Pure: no session is made, and the shell is looked up by the probe given.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS, ConfigError, SETTING_KEYS, type LoadedSettings, type SettingKey, type SettingSource } from "../src/settings.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../src/tools/index.ts";
import { resolveSessionFacts, sessionSettings, UnusableRecord, type FactsOptions, type Recorded } from "../src/session-facts.ts";
import { UnusableRecord as RunnerUnusableRecord } from "../src/runner.ts";

function loaded(change: (settings: LoadedSettings["settings"]) => void = () => {}, sources: Partial<Record<SettingKey, SettingSource>> = {}): LoadedSettings {
  const settings = structuredClone(DEFAULT_SETTINGS);
  change(settings);
  return {
    settings,
    sources: { ...(Object.fromEntries(SETTING_KEYS.map((key) => [key, "default"])) as Record<SettingKey, SettingSource>), ...sources },
    files: { user: "C:/user/config.json", project: "C:/project/.quartermaster/config.json" },
    projectFiles: [],
    unknown: [],
    notices: [],
  };
}

const options: FactsOptions = { cwd: "C:/new", provider: "anthropic", model: "claude-sonnet-4-5", brief: false };
const powershell = (name: string) => ({ name: name as "powershell", program: "powershell", recorded: "powershell", label: "PowerShell" });
const noBash = (name: string) => (name === "bash" ? undefined : powershell(name));

function recorded(over: Partial<Recorded> = {}): Recorded {
  return {
    adaptiveThinking: false,
    toolInterface: "default",
    masking: null,
    summarising: null,
    sessionId: "s1",
    cwd: "C:/recorded",
    systemPrompt: "system",
    renderSystem: undefined,
    tools: [{ name: "read", description: "", parameters: {} }, { name: "shell", description: "", parameters: {} }],
    toolOutputCap: 1234,
    previewRules: ["cap", "evidence"],
    permissionLevel: "yolo",
    thinking: "high",
    shell: "powershell",
    lookup: [],
    messages: [],
    turns: [],
    autoContinueCount: 0,
    skillFolders: [],
    ...over,
  } as Recorded;
}

describe("resolveSessionFacts", () => {
  test("a new session takes its options first, then its settings", () => {
    const facts = resolveSessionFacts({ ...options, permissionLevel: "yolo", thinking: "low", toolOutputCap: 99 }, undefined, loaded(), false, powershell);
    expect(facts.cwd).toBe("C:/new");
    expect(facts.permissionLevel).toBe("yolo");
    expect(facts.thinking).toBe("low");
    expect(facts.toolOutputCap).toBe(99);
    expect(facts.shell.label).toBe("PowerShell");
    expect(facts.toolInterface).toBe(DEFAULT_SETTINGS.tools.interface);
  });

  test("a new session without options takes the defaults", () => {
    const facts = resolveSessionFacts(options, undefined, loaded((s) => { s.thinking = "medium"; }), false, powershell);
    expect(facts.thinking).toBe("medium");
    expect(facts.toolOutputCap).toBe(DEFAULT_TOOL_OUTPUT_CAP);
    expect(facts.permissionLevel).toBe(DEFAULT_SETTINGS.permissionLevel);
  });

  test("a continued session keeps every recorded choice, whatever its options and settings say", () => {
    const settings = loaded((s) => { s.thinking = "low"; s.contextPolicy = "full"; });
    const facts = resolveSessionFacts({ ...options, permissionLevel: "ask", thinking: "low", toolOutputCap: 5 }, recorded(), settings, false, powershell);
    expect(facts.cwd).toBe("C:/recorded");
    expect(facts.permissionLevel).toBe("yolo");
    expect(facts.thinking).toBe("high");
    expect(facts.toolOutputCap).toBe(1234);
    expect(facts.previewRules).toEqual(["cap", "evidence"]);
    expect(facts.masking).toBeNull();
    expect(facts.explainReads).toBe(true);
    expect(facts.toolInterface).toBe("default");
  });

  test("a continued session has the file interface exactly when its record has the file tool", () => {
    const facts = resolveSessionFacts(options, recorded({ tools: [{ name: "file", description: "", parameters: {} }] }), loaded(), false, powershell);
    expect(facts.toolInterface).toBe("file");
    expect(facts.explainReads).toBe(false);
    expect(facts.shellOn).toBe(false);
  });

  test("the full context policy turns masking and summarising off for a new session", () => {
    const facts = resolveSessionFacts(options, undefined, loaded((s) => { s.contextPolicy = "full"; }), false, powershell);
    expect(facts.masking).toBeNull();
    expect(facts.summarising).toBeNull();
    expect(facts.previewRules).toEqual(["cap"]);
  });

  test("a chat always runs PowerShell", () => {
    const facts = resolveSessionFacts(options, undefined, loaded((s) => { s.shell = "bash"; }), true, noBash);
    expect(facts.shell.name).toBe("powershell");
  });

  test("bash without Git Bash stops a new session with the file that set it, and a continued one as unusable", () => {
    const bash = loaded((s) => { s.shell = "bash"; }, { shell: "project" });
    expect(() => resolveSessionFacts(options, undefined, bash, false, noBash)).toThrow(ConfigError);
    expect(() => resolveSessionFacts(options, recorded({ shell: "bash" }), loaded(), false, noBash)).toThrow(UnusableRecord);
  });

  test("bash without Git Bash is no obstacle when the shell tool is off", () => {
    const off = loaded((s) => { s.shell = "bash"; s.tools.shell = false; });
    expect(resolveSessionFacts(options, undefined, off, false, noBash).shell).toMatchObject({ name: "bash", label: "Git Bash" });
    const recordedOff = recorded({ shell: "bash", tools: [] });
    expect(resolveSessionFacts(options, recordedOff, loaded(), false, noBash).shellOn).toBe(false);
  });

  test("the runner's UnusableRecord is the same class", () => {
    expect(RunnerUnusableRecord).toBe(UnusableRecord);
  });
});

describe("sessionSettings", () => {
  test("a continued session keeps its recorded adaptive thinking and tool interface", () => {
    const base = loaded((s) => { s.adaptiveThinking = false; });
    const kept = sessionSettings(base, recorded({ adaptiveThinking: true, toolInterface: "compact" }));
    expect(kept.settings.adaptiveThinking).toBe(true);
    expect(kept.settings.tools.interface).toBe("compact");
    expect(sessionSettings(base, undefined)).toBe(base);
  });
});
