import type { LoadedSettings } from "../settings.ts";
import { DEFAULT_PREVIEW_RULES } from "./preview.ts";
import { SUMMARISER_NAMES, withSummarisers } from "./summarisers.ts";

/** Select once for a new session. Continuations use their recorded list. */
export function sessionPreviewRules({ settings, sources }: LoadedSettings, provider: string, model: string, main: boolean): string[] {
  if (settings.contextPolicy === "full") return ["cap"];
  const maximum = settings.contextPolicy === "maximum";
  const defaults = maximum && sources.summarisers === "default";
  const astra = main && provider === "codex" && model === "gpt-6.3-astra" && settings.tools.interface === "compact";
  let summaries = settings.summarisers;
  if (defaults) summaries = astra ? ["evidence", ...SUMMARISER_NAMES] : SUMMARISER_NAMES;
  const base = maximum && (defaults || summaries.includes("evidence"))
    ? ["slice", "maximum-adaptive", "outline", "preview"] : DEFAULT_PREVIEW_RULES;
  return withSummarisers(base, summaries);
}
