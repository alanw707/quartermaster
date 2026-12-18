/**
 * The preview rules' types (preview.ts), apart from it, so the summarisers it loads share them
 * without importing it (scripts/check-imports.ts fails on any import cycle, type-only ones included).
 * Each is re-exported from preview.ts.
 */
import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import type { Stored } from "./output-store.ts";

type Content = AgentToolResult<unknown>["content"];

/** What a rule is given: the full result, and what it needs to decide. */
export type PreviewInput = {
  content: Content;
  isError: boolean;
  /** The tool's own details, e.g. a shell command's `exitCode`. */
  details?: unknown;
  toolName: string;
  args: unknown;
  /** The session's tool output cap, in characters. */
  cap: number;
  /** Where the full text is kept. */
  stored: Stored;
};

/** A rule's answer: what the model is shown instead, and why. */
export type Shown = { content: Content; reason: string; details?: Record<string, unknown> };

export type PreviewRule = {
  name: string;
  /** Undefined when this rule has nothing to change: the next rule is asked. */
  show(input: PreviewInput): Shown | undefined;
};
