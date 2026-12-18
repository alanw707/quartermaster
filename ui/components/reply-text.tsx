import { reviewReport } from "../review-report.ts";
import { Markdown } from "./markdown.tsx";

/**
 * A reply's text. A finished reply that is wholly a review report (`reviewReport`) is folded behind its
 * "Review total" line; opened, the Standards and Spec sections. Any other reply, or one still streaming, as written.
 */
export function ReplyText({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const report = streaming ? undefined : reviewReport(text);
  if (!report) return <Markdown text={text} streaming={streaming} />;
  return (
    <details class="review-report">
      <summary>{report.total}</summary>
      <Markdown text={report.body} />
    </details>
  );
}
