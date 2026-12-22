/** What the footer says of a pull request, and when to read it again (ADR-0036): apart from the page, so bun test reaches it. */
import type { PullView } from "../../src/serve/pulls-api.ts";

/** How long until it is worth reading again: soon while checks run, seldom otherwise, never once it is closed. */
export function nextLook(view: PullView | undefined): number | undefined {
  if (view?.pull?.state !== "open") return undefined;
  return view.pull.checks.some((check) => check.state === "running") ? 20_000 : 60_000;
}

/** Where a pull request stands. `next`: the one thing that matters now, for the footer. `failing`: it needs something done. */
export function pullWords({ pull, waiting }: PullView): { words: string; next: string; failing: boolean } | undefined {
  if (!pull) return undefined;
  if (pull.state !== "open") {
    const words = pull.state === "merged" ? "Merged" : "Closed";
    return { words, next: words, failing: false };
  }
  const count = (state: string) => pull.checks.filter((check) => check.state === state).length;
  const failed = count("failed");
  const push = waiting && waiting.files + waiting.commits > 0 ? ["Changes to push"] : [];
  const stands = [
    ...(pull.conflicts ? [`Conflicts with ${pull.base}`] : []),
    ...(failed ? [`${failed} ${failed === 1 ? "check" : "checks"} failing`] : count("running") ? ["Checks running"] : count("passed") ? ["Checks pass"] : []),
  ];
  return { words: [...(pull.draft ? ["Draft"] : []), ...stands, ...push].join(" · "), next: push[0] ?? stands[0] ?? "", failing: failed > 0 || pull.conflicts };
}
