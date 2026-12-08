import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { contextReport } from "../context-report.ts";
import { loadPriceTable, priceFor, type PriceTable } from "../cost.ts";
import { sessionsDir } from "../paths.ts";
import { DamagedRecordError, readRecord } from "../record.ts";
import { reprice, type Repricing } from "../reprice.ts";
import { summarise } from "../sessions.ts";
import { NOTHING_TO_SUGGEST, suggest, THRESHOLDS, type SessionFacts } from "../suggestions.ts";
import { loadWarningSettings } from "../warnings.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Suggestions:
 *
 *   GET /api/suggestions?recent=N   suggestions over the N most recent sessions (default 20)
 *
 * Records are read, never written. A damaged record is skipped and listed.
 */
export function addSuggestionRoutes(router: Router): void {
  router.get("/api/suggestions", ({ url }) => {
    const asked = url.searchParams.get("recent");
    const recent = asked === null ? THRESHOLDS.recentSessions : Number(asked);
    if (!Number.isInteger(recent) || recent < 1) throw new ApiError(400, `"recent" must be a whole number of sessions, 1 or more`);

    const dir = sessionsDir();
    const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")) : [];
    // Session ids start with the UTC start time, so names sort by start time.
    const newest = files.sort().reverse().slice(0, recent);

    const tables = new Map<string, PriceTable | null>();
    const tableFor = (provider: string | undefined): PriceTable | null => {
      if (!provider) return null;
      if (!tables.has(provider)) {
        try {
          tables.set(provider, loadPriceTable(provider));
        } catch {
          tables.set(provider, null);
        }
      }
      return tables.get(provider)!;
    };

    const facts: SessionFacts[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const name of newest) {
      const path = join(dir, name);
      let events;
      let torn = false;
      try {
        events = readRecord(path, () => (torn = true));
      } catch (error) {
        if (!(error instanceof DamagedRecordError)) throw error;
        skipped.push({ id: name.replace(/\.jsonl$/, ""), reason: error.message.replace(/^qm: /, "") });
        continue;
      }
      const summary = summarise(path, events, torn ? 1 : 0);
      const table = tableFor(summary.provider);
      const repricings: Repricing[] = [];
      if (table && summary.provider) {
        for (const model of Object.keys(table.models)) {
          if (model === summary.model || !priceFor(table, model)) continue;
          const result = reprice(events, { provider: summary.provider, model }, table);
          if (result.kind === "repriced") repricings.push(result);
        }
      }
      facts.push({
        id: summary.id,
        provider: summary.provider,
        model: summary.model,
        turns: summary.turns,
        // An unreadable price table leaves the limit to the record alone.
        context: contextReport(events, table ?? { provider: summary.provider ?? "?", unit: "USD", perTokens: 1_000_000, models: {} }),
        repricings,
      });
    }

    const suggestions = suggest(facts, { contextShare: loadWarningSettings().contextShare });
    return json({
      recent,
      sessions: facts.map((f) => f.id),
      skipped,
      suggestions,
      ...(suggestions.length === 0 ? { message: NOTHING_TO_SUGGEST } : {}),
    });
  });
}
