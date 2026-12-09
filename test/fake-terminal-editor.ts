import { appendFileSync, writeFileSync } from "node:fs";

/**
 * A stand-in for a terminal editor such as vim as `$EDITOR`: like one, it
 * reads what the developer types from the stdin it shares with `qm`. It
 * writes `QM_TEST_EDITOR_STARTED` once running, reads one line from stdin,
 * appends it to the file, and exits. With no line within 10 s (`qm` still
 * holding the input), it exits 3 and changes nothing.
 */
const path = process.argv.at(-1)!;
writeFileSync(process.env.QM_TEST_EDITOR_STARTED!, "");
const reader = Bun.stdin.stream().getReader();
const decoder = new TextDecoder();
let typed = "";
const timeout = setTimeout(() => process.exit(3), 10_000);
while (!typed.includes("\n")) {
  const { value, done } = await reader.read();
  if (done) process.exit(4);
  typed += decoder.decode(value, { stream: true });
}
clearTimeout(timeout);
appendFileSync(path, "\n" + typed.split("\n")[0]!.trim() + "\n");
process.exit(0);
