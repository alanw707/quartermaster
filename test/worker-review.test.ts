import { expect, test } from "bun:test";
import { acceptedWords, reviewSummary } from "../ui/state/worker-review.ts";

test("count conflicting paths once across multiple jobs on Windows", () => {
  const workers = ["app.ts", "APP.ts", "app.ts"].map((path) => ({
    state: "reported", files: [{ path, conflict: true }],
  }));
  expect(reviewSummary({ workers })).toBe("3 of 3 workers reported · 1 file · 1 in conflict");
  workers[0]!.files.push({ path: "ui/app.ts", conflict: false });
  expect(reviewSummary({ workers })).toBe("3 of 3 workers reported · 2 files · 1 in conflict");
});

test("partial work, startup failures and missing changes stay visible", () => {
  const workers = ["reported", "failed", "cancelled", "stopped"].map((state) => ({ state, files: [] }));
  expect(reviewSummary({ workers, unstarted: [{}] })).toBe("1 of 5 workers reported · 0 files");
  const missing = { state: "reported", files: [], worktree: { exists: false } };
  expect(reviewSummary({ workers: [missing] })).toBe("1 of 1 workers reported · 0 visible files · Some changes unavailable");
  expect(reviewSummary({ workers: [{ ...missing, discarded: true }] })).toBe("1 of 1 workers reported · 0 files");
});

test("an accept that wrote nothing does not claim success", () => {
  const counts = { applied: 0, conflict: 0, skipped: 0, changed: 0 };
  expect(acceptedWords(counts)).toBe("Nothing to apply");
  expect(acceptedWords({ ...counts, changed: 1 })).toBe("Nothing applied. 1 changed meanwhile and left as it is");
});
