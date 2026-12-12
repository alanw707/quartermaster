import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import { capResult } from "../tools/cap.ts";
import type { OutputStore, Stored } from "./output-store.ts";

/**
 * The preview step (milestone seven): what the model is shown of a new tool
 * result. It runs where the cap always ran, after extensions' `tool_result`
 * handlers and before the result is recorded, so what it chose is what the
 * record holds and the request rebuild needs nothing new (ADR-0003).
 *
 * The full text goes to the Output Store first. A rule then decides what the
 * model sees; it is pure and deterministic (no clock, no files), so a replay
 * over the store reaches the same answer. The session's rules are recorded in
 * `session_start.previewRules` and kept by a continued session, as its tools
 * are (ADR-0006).
 */

type Content = AgentToolResult<unknown>["content"];

/** What a rule is given: the full result, and what it needs to decide. */
export type PreviewInput = {
  content: Content;
  isError: boolean;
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

/** Recorded on every text result as `details.shown`: which rule chose what the model saw, and where the whole is. */
export type ShownRecord = { rule: string; reason: string; sha256: string; chars: number };

/** The cap as it always was: the first `cap` characters, and a notice saying so (src/tools/cap.ts). */
export const capRule: PreviewRule = {
  name: "cap",
  show({ content, cap }) {
    const capped = capResult({ content, details: {} }, cap);
    if (!capped) return undefined;
    return { content: capped.content, reason: `over the cap of ${cap} characters`, details: capped.details as Record<string, unknown> };
  },
};

/** Every rule a session can name, by name. */
export const PREVIEW_RULES: Record<string, PreviewRule> = { [capRule.name]: capRule };

/** The rules a new session starts with, in the order they are asked. */
export const DEFAULT_PREVIEW_RULES = ["cap"];

/**
 * The text of a result's text blocks, run together as the store keeps it. With
 * no separator, a rule over this one text shows the model the same characters
 * as over the blocks it came from, so a replay from the store reproduces them.
 */
export function textOf(content: Content): string {
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

/** The rules' choice for one result: what the model sees, the details the rule adds, and the record of it. */
export type Choice = { content: Content; details: Record<string, unknown>; shown: ShownRecord };

/**
 * Ask the rules, in order, what the model sees of a result whose full text is
 * already stored; the first that answers decides, and none answering means the
 * whole result. Pure: the runner and a replay reach the same choice.
 */
export function choose(input: PreviewInput, rules: readonly string[]): Choice {
  const { stored } = input;
  for (const name of rules) {
    const rule = PREVIEW_RULES[name];
    if (!rule) throw new Error(`no preview rule "${name}"`);
    const shown = rule.show(input);
    if (!shown) continue;
    return { content: shown.content, details: shown.details ?? {}, shown: { rule: name, reason: shown.reason, sha256: stored.sha256, chars: stored.chars } };
  }
  return { content: input.content, details: {}, shown: { rule: "whole", reason: "within every rule's limits", sha256: stored.sha256, chars: stored.chars } };
}

/**
 * Store a result's full text and let the session's rules choose what the model
 * sees. Returns the result to record, `details.shown` added. A result with no
 * text (an image) is left as it is.
 */
export function preview(
  result: { content: Content; details: unknown; isError: boolean },
  context: { toolName: string; args: unknown; cap: number; rules: readonly string[]; store: OutputStore },
): { content: Content; details: unknown } {
  if (!result.content.some((block) => block.type === "text")) return { content: result.content, details: result.details };
  const stored = context.store.put(textOf(result.content));
  const input: PreviewInput = { content: result.content, isError: result.isError, toolName: context.toolName, args: context.args, cap: context.cap, stored };
  const choice = choose(input, context.rules);
  const base = typeof result.details === "object" && result.details !== null ? result.details : {};
  return { content: choice.content, details: { ...base, ...choice.details, shown: choice.shown } };
}
