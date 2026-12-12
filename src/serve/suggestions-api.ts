import { basename } from "node:path";
import { loadSettings } from "../settings.ts";
import { DamagedRecordError } from "../record.ts";
import { readSession, recordPaths } from "../sessions.ts";
import { NOTHING_TO_SUGGEST, priceTables, rulesChecked, sessionFacts, suggest, THRESHOLDS, type SessionFacts } from "../suggestions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Suggestions:
 *
 *   GET /api/suggestions?recent=N   suggestions over the N most recent sessions (default 20),
 *                                   with `rules`: what each rule looks for, as the thresholds in effect have it
 *
 * Records are read, never written. A damaged record is skipped and listed.
 */
export function addSuggestionRoutes(router: Router): void {
  router.get("/api/suggestions", ({ url }) => {
    const asked = url.searchParams.get("recent");
    const recent = asked === null ? THRESHOLDS.recentSessions : Number(asked);
    if (!Number.isInteger(recent) || recent < 1) throw new ApiError(400, `"recent" must be a whole number of sessions, 1 or more`);

    const tables = priceTables();
    const facts: SessionFacts[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const path of recordPaths().slice(0, recent)) {
      try {
        facts.push(sessionFacts(readSession(path), tables));
      } catch (error) {
        if (!(error instanceof DamagedRecordError)) throw error;
        skipped.push({ id: basename(path, ".jsonl"), reason: error.message.replace(/^qm: /, "") });
      }
    }

    // The user's settings: these sessions span folders, so no project's file applies.
    const { settings } = loadSettings();
    const ruleSettings = { contextShare: settings.warnings.contextShare, handoffShare: settings.handoff.contextShare };
    const suggestions = suggest(facts, ruleSettings);
    return json({
      recent,
      rules: rulesChecked(ruleSettings),
      sessions: facts.map((f) => f.id),
      skipped,
      suggestions,
      ...(suggestions.length === 0 ? { message: NOTHING_TO_SUGGEST } : {}),
    });
  });
}
