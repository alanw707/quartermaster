import { workerOutcome } from "../workers/list-facts.ts";
import { addCosts, costOf, loadPriceTable, priceFor, type Cost, type PriceTable } from "../cost.ts";
import { isProvider } from "../providers.ts";
import type { indexedSession } from "../sessions.ts";
import { agentSizes } from "./sizes.ts";

type RecordFacts = ReturnType<typeof indexedSession>;
type Sample = { agent: string; chief: string; omitted: number; delta: Cost | null };

function negate(cost: Cost): Cost {
  return { ...cost, amount: -cost.amount, alsoIn: cost.alsoIn?.map(c => ({ ...c, amount: -c.amount })) };
}

export function comparisons(workers: RecordFacts[], chiefs: Map<string, RecordFacts>) {
  const prices = new Map<string, PriceTable>();
  const samples: Sample[] = [];
  const shares = new Map<string, number>();
  const overhead = new Map<string, number>();
  let ordinary = 0;
  for (const { summary, index } of workers) {
    const report = index.facts.findLast(e => e.type === "worker_report");
    const start = index.facts.find(e => e.type === "session_start");
    const sizes = agentSizes(start?.agentSizes);
    if (workerOutcome(report, summary.endReason) !== "finished" || !sizes || !("tools" in sizes)) continue;
    const requests = summary.turns.reduce((n, t) => n + t.requests, 0);
    if (!requests) continue;
    if (typeof start?.agentName !== "string") { ordinary++; continue; }
    const chief = summary.brief!.chief;
    const parent = chiefs.get(chief);
    if (!parent) continue;
    const choice = parent.index.facts.findLast(e => (e.type === "session_start" || e.type === "model_changed") && e.time <= start.time);
    if (!overhead.has(chief)) {
      const list = agentSizes(parent.index.facts.find(e => e.type === "session_start")?.agentSizes);
      if (!list || !("overhead" in list)) continue;
      overhead.set(chief, list.overhead * parent.summary.turns.reduce((n, t) => n + t.requests, 0) / 4);
    }
    shares.set(chief, (shares.get(chief) ?? 0) + 1);
    const omitted = (sizes.ordinaryTools + sizes.ordinarySkills - sizes.tools - sizes.skills) * requests / 4;
    const { cost, tokens } = summary.total;
    let delta: Cost | null = null;
    if (cost && choice && typeof choice.provider === "string" && isProvider(choice.provider) && typeof choice.model === "string") {
      const provider = choice.provider;
      if (!prices.has(provider)) prices.set(provider, loadPriceTable(provider));
      const price = priceFor(prices.get(provider)!, choice.model);
      if (price) delta = addCosts(costOf(tokens, price, provider), negate(cost));
    }
    samples.push({ agent: start.agentName, chief, omitted, delta });
  }
  const groups = new Map<string, { jobs: number; tokens: number; cost: Cost | null }>();
  for (const { agent, chief, omitted, delta } of samples) {
    const group = groups.get(agent) ?? { jobs: 0, tokens: 0, cost: delta };
    group.tokens += omitted - overhead.get(chief)! / shares.get(chief)!;
    if (group.jobs++) group.cost = group.cost && delta && addCosts(group.cost, delta);
    groups.set(agent, group);
  }
  return (agent: string | null) => {
    const group = agent && groups.get(agent);
    if (!group || ordinary < 10 || group.jobs < 10) return null;
    return { jobs: group.jobs, ordinaryJobs: ordinary, tokensNotSent: Math.round(group.tokens), chiefModelSavings: group.cost };
  };
}
