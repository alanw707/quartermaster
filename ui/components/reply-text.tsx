import { reviewReport } from "../review-report.ts";
import { planIn } from "../../src/plan-draft.ts";
import { Markdown } from "./markdown.tsx";
import { PlanReply } from "./studio/plan-card.tsx";

/**
 * A reply's text. A finished reply that is wholly a review report (`reviewReport`) is folded behind its
 * "Review total" line; opened, the Standards and Spec sections. One that ends in a plan (ADR-0037) shows it as a card.
 * Any other reply, or one still streaming, as written.
 */
export function ReplyText({ text, streaming = false }: { text: string; streaming?: boolean }) {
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
