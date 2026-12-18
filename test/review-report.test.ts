import { expect, test } from "bun:test";
import { reviewReport } from "../ui/review-report.ts";

/** The report a goal's review step wrote as its reply (the user's 0.5.22 session, seq 1038). */
const report = "## Standards\nNo documented violations. I addressed both maintainability suggestions.\n\n"
  + "## Spec\nNo gaps found. The regression test shows one required task blocking review.\n\n"
  + "Review total: two standards suggestions resolved, zero spec findings.";

test("a reply that is a Standards and Spec review folds behind its total", () => {
  expect(reviewReport(report)).toEqual({
    total: "Review total: two standards suggestions resolved, zero spec findings.",
    body: "## Standards\nNo documented violations. I addressed both maintainability suggestions.\n\n"
      + "## Spec\nNo gaps found. The regression test shows one required task blocking review.",
  });
  expect(reviewReport(`\n${report}\n`)?.total).toStartWith("Review total:");
  expect(reviewReport(report.replace("## Spec", "### Specification"))).toBeDefined();
});

test("anything that is not wholly the review is left as it is", () => {
  // Answer text before the report, or after its total.
  expect(reviewReport(`Here is what I found.\n\n${report}`)).toBeUndefined();
  expect(reviewReport(`${report}\n\nNext I will release 0.5.22.`)).toBeUndefined();
  // Another section in it.
  expect(reviewReport(report.replace("## Spec", "## Notes\nShip it.\n\n## Spec"))).toBeUndefined();
  // Not both reviews, or no total.
  expect(reviewReport(report.replace("## Spec\n", "Spec:\n"))).toBeUndefined();
  expect(reviewReport(report.replace("Review total:", "Total:"))).toBeUndefined();
  // A total that runs on past one line.
  expect(reviewReport(`${report}\nAnd more.`)).toBeUndefined();
  expect(reviewReport("")).toBeUndefined();
});
