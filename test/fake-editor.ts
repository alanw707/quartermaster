import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

/**
 * A stand-in for `$EDITOR` in the command-line tests: it is run with the
 * file to edit as its last argument, notes the path and what it found in
 * `QM_TEST_EDITOR_LOG`, and rewrites the file with `QM_TEST_EDITED_TEXT`.
 */
const path = process.argv.at(-1)!;
const before = readFileSync(path, "utf8");
const log = process.env.QM_TEST_EDITOR_LOG;
if (log) appendFileSync(log, JSON.stringify({ path, before }) + "\n");
writeFileSync(path, process.env.QM_TEST_EDITED_TEXT ?? before);
