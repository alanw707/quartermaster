/**
 * Syntax highlighting for code blocks, with highlight.js's core and only the
 * languages a reply uses. Each language is its own chunk of the bundle
 * (`import()`), fetched the first time a code block names it; until it
 * arrives the block shows as plain text, then re-renders highlighted.
 */
import hljs from "highlight.js/lib/core";
import type { LanguageFn } from "highlight.js";
import { signal } from "@preact/signals";

type Loader = () => Promise<{ default: LanguageFn }>;

/** The languages offered, by highlight.js name. Each `import()` is a chunk of its own. */
const LANGUAGES: Record<string, Loader> = {
  bash: () => import("highlight.js/lib/languages/bash"),
  c: () => import("highlight.js/lib/languages/c"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  csharp: () => import("highlight.js/lib/languages/csharp"),
  css: () => import("highlight.js/lib/languages/css"),
  diff: () => import("highlight.js/lib/languages/diff"),
  go: () => import("highlight.js/lib/languages/go"),
  ini: () => import("highlight.js/lib/languages/ini"),
  java: () => import("highlight.js/lib/languages/java"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  json: () => import("highlight.js/lib/languages/json"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  powershell: () => import("highlight.js/lib/languages/powershell"),
  python: () => import("highlight.js/lib/languages/python"),
  rust: () => import("highlight.js/lib/languages/rust"),
  sql: () => import("highlight.js/lib/languages/sql"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  xml: () => import("highlight.js/lib/languages/xml"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
};

/** Names a fence may use for a language, beyond its own. */
const ALIASES: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  "c++": "cpp",
  cs: "csharp",
  "c#": "csharp",
  golang: "go",
  toml: "ini",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsonc: "json",
  md: "markdown",
  ps1: "powershell",
  pwsh: "powershell",
  ps: "powershell",
  py: "python",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  html: "xml",
  svg: "xml",
  yml: "yaml",
  patch: "diff",
};

/** The highlight.js name for a fence's language, if it is one offered. */
export function languageOf(fence: string): string | undefined {
  const name = fence.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const known = ALIASES[name] ?? name;
  return Object.hasOwn(LANGUAGES, known) ? known : undefined;
}

/** Bumped each time a language arrives, so what rendered without it renders again. */
export const languagesLoaded = signal(0);

const loading = new Map<string, Promise<void>>();

/** The languages loaded so far, by highlight.js name: what the page has fetched. */
export function loadedLanguages(): string[] {
  return hljs.listLanguages();
}

/** Fetch a language once; `languagesLoaded` tells when it is ready. */
export function loadLanguage(name: string): Promise<void> {
  let pending = loading.get(name);
  if (!pending) {
    pending = LANGUAGES[name]!().then(
      (module) => {
        hljs.registerLanguage(name, module.default);
        languagesLoaded.value++;
      },
      // A chunk that failed to load leaves the block plain; the next reply tries again.
      () => void loading.delete(name),
    );
    loading.set(name, pending);
  }
  return pending;
}

/**
 * `code` highlighted as HTML (highlight.js escapes the text), or undefined
 * when its language is not offered or not loaded yet: then the caller shows
 * it plain, and `loadLanguage` has been asked for it.
 */
export function highlight(code: string, fence: string): string | undefined {
  const name = languageOf(fence);
  if (!name) return undefined;
  if (!hljs.getLanguage(name)) {
    void loadLanguage(name);
    return undefined;
  }
  return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
}
