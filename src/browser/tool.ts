import { Type, type Static } from "@mariozechner/pi-ai";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UndescribedTool } from "../tools/context.ts";
import { originAllowed, originOf } from "./origins.ts";
import { fillPlainText, type ConsoleEntry, type SessionBrowser } from "./session-browser.ts";

/**
 * `browser` (milestone fourteen, ticket 02; ADR-0029): the model's view of the app it builds, in the
 * session's own Edge (session-browser.ts). A Resident Tool, sent in full after the built-ins and
 * before `delegate`, in a session whose config approves origins or has a visual check.
 *
 * - `open` a `url`, on an approved origin only: anywhere else is refused before Edge is asked, and
 *   recorded (`browser_action { refused: "origin" }`). A link, script or redirect that leaves the
 *   approved origins is stopped by the browser itself (`SessionBrowser.origins`), and recorded too.
 * - `click` or `type` into an element by `selector` (CSS, or Playwright's `text=…`, `role=…`).
 * - Those three answer with the page's accessibility snapshot, as text, cut to the output cap.
 * - `snapshot`: the same snapshot again. `console`: the console's errors and warnings, and uncaught
 *   errors, since the last read.
 * - `screenshot`: the viewport as a PNG, stored as `<outputs>/<sha256>.png`; the result's text gives
 *   its path, and the image goes to the model in this result only.
 *
 * Every action is recorded as a `browser_action` event, beside the call's own `tool_call` and
 * `tool_result`. `evidence` (ticket 03) attaches a screenshot or the console to a check or an
 * acceptance criterion.
 */

export const BROWSER = "browser";

export const BROWSER_ACTIONS = ["open", "click", "type", "snapshot", "screenshot", "console"] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];

/** The actions that change nothing on the page: decided as read-only, never asked about. A screenshot is stored in the session's outputs only. */
export const READ_ONLY_ACTIONS: ReadonlySet<BrowserAction> = new Set(["snapshot", "console", "screenshot"]);

/** Parameter descriptions stay in code (ADR-0012); the tool's own description is `prompts/tools/browser.md`. */
export const BROWSER_PARAMETERS = Type.Object({
  action: Type.Union(BROWSER_ACTIONS.map((action) => Type.Literal(action))),
  url: Type.Optional(Type.String({ description: "For open." })),
  selector: Type.Optional(Type.String({ description: "For click and type: CSS or text=…" })),
  text: Type.Optional(Type.String({ description: "For type." })),
  evidence: Type.Optional(Type.String({ description: "A check's name or criterion's number this supports." })),
});
export type BrowserArgs = Static<typeof BROWSER_PARAMETERS>;

/** A screenshot as stored: its SHA-256, its file, and its size in bytes. */
export type StoredScreenshot = { sha256: string; path: string; bytes: number };

/** What a `browser_action` event holds (besides its type, time and seq). */
export type BrowserActionFields = {
  toolCallId?: string;
  action: BrowserAction | "navigation";
  /** The URL asked for (`open`, a refused navigation) or the page's URL after the action. */
  url?: string;
  selector?: string;
  /** Not done: the origin is not approved. */
  refused?: "origin";
  /** The action failed: a timeout, no such element, a crash. */
  error?: string;
  screenshot?: StoredScreenshot;
  /** `console`: what it read; `errors` counts the error entries and uncaught errors. */
  console?: { errors: number; entries: ConsoleEntry[]; dropped?: number };
  /** Ticket 03: what this supports. */
  evidence?: EvidenceTarget;
};

/** A check by name, or an acceptance criterion by its number (1-based) in `acceptance` (ticket 03). */
export type EvidenceTarget = { kind: "check"; name: string } | { kind: "criterion"; number: number; text: string };

/** What the tool needs of its session, read when a call runs. */
export type BrowserHost = {
  browser(): SessionBrowser;
  /** The approved origins. */
  origins: readonly string[];
  /** Characters of text a result may carry (the session's `toolOutputCap`). */
  outputCap: number;
  /** Where screenshots are stored: the session's outputs folder. */
  screenshotsDir(): string;
  /** Append a `browser_action` event to the record. */
  record(fields: BrowserActionFields): void;
  /** Resolve `evidence` to a check or criterion; a string is why it cannot be (ticket 03). */
  evidenceTarget?(text: string): EvidenceTarget | string;
};

/** How long a click or typing waits for its element. */
const ACTION_TIMEOUT_MS = 10_000;

/** Store PNG bytes by their SHA-256 in `dir`, once. */
export function storeScreenshot(dir: string, png: Uint8Array): StoredScreenshot {
  const sha256 = createHash("sha256").update(png).digest("hex");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sha256}.png`);
  writeFileSync(path, png);
  return { sha256, path, bytes: png.byteLength };
}

/** Text cut to `cap` characters, saying so. */
export function cutText(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const notice = `\n[Page text cut: the first ${cap} of ${text.length} characters. Use a narrower selector, or a screenshot.]`;
  return text.slice(0, Math.max(0, cap - notice.length)) + notice;
}

const errorsIn = (entries: readonly ConsoleEntry[]) => entries.filter((entry) => entry.type === "error" || entry.type === "pageerror").length;

export function browserTool(host: () => BrowserHost): UndescribedTool<typeof BROWSER_PARAMETERS> {
  return {
    name: BROWSER,
    readOnly: (args) => READ_ONLY_ACTIONS.has((args as { action?: unknown } | undefined)?.action as BrowserAction),
    label: "Browser",
    parameters: BROWSER_PARAMETERS,
    async execute(toolCallId, args) {
      const session = host();
      const { action } = args;
      const fields: BrowserActionFields = { toolCallId, action };
      let evidence: EvidenceTarget | undefined;
      if (args.evidence !== undefined) {
        const found = session.evidenceTarget?.(args.evidence) ?? "evidence is not taken in this session";
        if (typeof found === "string") throw new Error(found);
        if (action !== "screenshot" && action !== "console") throw new Error("Only a screenshot or the console can be evidence.");
        evidence = found;
        fields.evidence = found;
      }
      const fail = (message: string): never => {
        session.record({ ...fields, error: message });
        throw new Error(message);
      };
      if (action === "open") {
        if (!args.url) fail("open needs a url.");
        const url = args.url!;
        fields.url = url;
        if (!originAllowed(url, session.origins)) {
          session.record({ ...fields, refused: "origin" });
          throw new Error(`Refused: ${originOf(url)} is not an approved origin. Approved: ${session.origins.join(", ")}. The developer approves origins in browser.origins.`);
        }
      }
      if ((action === "click" || action === "type") && !args.selector) fail(`${action} needs a selector.`);
      if (action === "type" && args.text === undefined) fail("type needs text.");
      const browser = session.browser();
      try {
        const page = await browser.page();
        if (action === "open") {
          const shown = await browser.open(args.url!);
          fields.url = shown.url;
          const snapshot = await page.ariaSnapshot();
          session.record(fields);
          return text(`Opened ${shown.url}${shown.status ? ` (HTTP ${shown.status})` : ""}: ${shown.title || "untitled"}\n\n${snapshot}`, session.outputCap, fields);
        }
        if (action === "click" || action === "type") {
          const element = page.locator(args.selector!).first();
          if (action === "click") await element.click({ timeout: ACTION_TIMEOUT_MS });
          else await fillPlainText(element, args.text!, ACTION_TIMEOUT_MS);
          // What the click started: a navigation, or a script's change, given a moment.
          await page.waitForLoadState("load", { timeout: ACTION_TIMEOUT_MS }).catch(() => {});
          fields.url = page.url();
          fields.selector = args.selector!;
          const snapshot = await page.ariaSnapshot();
          session.record(fields);
          const did = action === "click" ? `Clicked ${args.selector}` : `Typed into ${args.selector}`;
          return text(`${did}. Now at ${page.url()}: ${(await page.title()) || "untitled"}\n\n${snapshot}`, session.outputCap, fields);
        }
        if (action === "snapshot") {
          fields.url = page.url();
          session.record(fields);
          return text(`${page.url()}: ${(await page.title()) || "untitled"}\n\n${await page.ariaSnapshot()}`, session.outputCap, fields);
        }
        if (action === "console") {
          fields.url = page.url();
          const { entries, dropped } = browser.takeConsole();
          const shown = entries.filter((entry) => entry.type === "error" || entry.type === "warning" || entry.type === "pageerror");
          fields.console = { errors: errorsIn(shown), entries: shown, ...(dropped > 0 ? { dropped } : {}) };
          session.record(fields);
          const lines = shown.map((entry) => `${entry.type}: ${entry.text}${entry.url ? ` (${entry.url})` : ""}`);
          const head = shown.length === 0 ? "No console errors or warnings since the last read." : `${fields.console.errors} error(s), ${shown.length - fields.console.errors} warning(s) since the last read:`;
          const supports = evidence ? `\nRecorded as evidence for ${evidenceWords(evidence)}.` : "";
          return text([head, ...lines].join("\n") + supports, session.outputCap, fields);
        }
        // screenshot
        fields.url = page.url();
        const png = await page.screenshot({ type: "png" });
        const stored = storeScreenshot(session.screenshotsDir(), png);
        fields.screenshot = stored;
        session.record(fields);
        const supports = evidence ? ` Recorded as evidence for ${evidenceWords(evidence)}.` : "";
        return {
          content: [
            { type: "text", text: `Screenshot of ${page.url()} saved to ${stored.path} (sha256 ${stored.sha256.slice(0, 12)}).${supports}` },
            { type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" },
          ],
          details: { browser: fields },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0]! : String(error);
        return fail(message);
      }
    },
  };
}

/** A check or criterion as said to the model: `the check "e2e"`, `criterion 2`. */
export function evidenceWords(target: EvidenceTarget): string {
  return target.kind === "check" ? `the check "${target.name}"` : `criterion ${target.number}`;
}

function text(body: string, cap: number, fields: BrowserActionFields) {
  return { content: [{ type: "text" as const, text: cutText(body, cap) }], details: { browser: fields } };
}

/**
 * Whether a new session gets the `browser` tool: its config names `browser.origins`, or a check is
 * `kind: "visual"` (ticket 04). A continued session has it only if its recorded tool set does (ADR-0006).
 */
export function browserWanted(settings: { browser: { origins: readonly string[] | null }; checks: { list: readonly import("../checks/config.ts").CheckConfig[] } }): boolean {
  return settings.browser.origins !== null || settings.checks.list.some((check) => check.visual !== undefined);
}
