import { reviewReport } from "../review-report.ts";
import { planIn } from "../../src/plan-draft.ts";
import { Markdown } from "./markdown.tsx";
import { PlanReply } from "./studio/plan-card.tsx";

/**
 * A reply's text. A finished reply that is wholly a review report (`reviewReport`) is folded behind its
 * "Review total" line; opened, the Standards and Spec sections. One that ends in a plan (ADR-0037) shows it as a card.
 * Any other reply, or one still streaming, as written.
 */
/** A goal's reply marks itself `BLOCKED:` for Quartermaster to read; the run's banner already says so to the reader. */
export const unprefixed = (text: string): string => String(text ?? "").replace(/^\s*BLOCKED:\s*(?:DECISION:\s*)?/i, "");

export function ReplyText({ text: written, streaming = false }: { text: string; streaming?: boolean }) {
  const text = unprefixed(written);
  if (planIn(text)) return <PlanReply text={text} streaming={streaming} words={words => <Markdown text={words} streaming={streaming} />} />;
  const report = streaming ? undefined : reviewReport(text);
  if (!report) return <Markdown text={text} streaming={streaming} />;
  return (
    <details class="review-report">
      <summary>{report.total}</summary>
      <Markdown text={report.body} />
    </details>
  );
}
