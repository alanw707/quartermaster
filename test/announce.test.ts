import { expect, test } from "bun:test";
import { spokenReply, turnWords } from "../ui/state/announce.ts";

test("a reply is spoken without markdown's marks, its code blocks named, and a long one cut at a word", () => {
  expect(spokenReply("## Result\n\nOne test **fails** in `a.ts`; see [the docs](https://example.com).\n\n- first\n- second"))
    .toBe("Result One test fails in a.ts; see the docs. first second");
  expect(spokenReply("Run this:\n\n```ts\nconst secret = 1;\n```\n\nThen stop.")).toBe("Run this: Code block. Then stop.");
  expect(spokenReply("Unfinished:\n\n```\nnever closed")).toBe("Unfinished: Code block.");
  expect(spokenReply("One **fails**.\n\n| Test | Result |\n|---|---|\n| login | failed |\n\nFix it?")).toBe("One fails. Test, Result. login, failed. Fix it?");
  const long = spokenReply("word ".repeat(200));
  expect(long).toEndWith("word… The rest is in the conversation.");
  expect(long.length).toBeLessThan(450);
});

test("the shown session's reply is read out; another's is only told of, by name", () => {
  const turn = { ok: true, interrupted: false, reply: "All 12 tests pass." };
  expect(turnWords(turn)).toBe("Quartermaster: All 12 tests pass.");
  expect(turnWords(turn, "Fix the login")).toBe("Fix the login has replied.");
  expect(turnWords({ ok: false, interrupted: false, failure: "The provider refused it." })).toBe("The reply stopped on a problem. The provider refused it.");
  expect(turnWords({ ok: false, interrupted: true })).toBe("Interrupted.");
});
