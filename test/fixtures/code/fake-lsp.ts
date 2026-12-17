// A stand-in language server for test/lsp.test.ts: answers `initialize` and
// `shutdown`, pushes one diagnostic naming a file's version whenever it is
// opened or changed (it answers no pulls), never answers "test/hang", and on
// "test/crash" writes to stderr and exits with code 3.
import { FrameReader, frame } from "../../../src/code/lsp.ts";

const reader = new FrameReader();
const send = (message: object) => process.stdout.write(frame(message));
const push = (params: unknown) => {
  const { textDocument } = params as { textDocument: { uri: string; version: number } };
  const diagnostic = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 2, message: `version ${textDocument.version}` };
  send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: textDocument.uri, diagnostics: [diagnostic] } });
};

for await (const chunk of Bun.stdin.stream()) {
  for (const message of reader.push(chunk)) {
    if (message.method === "initialize") send({ jsonrpc: "2.0", id: message.id, result: { capabilities: { textDocumentSync: 1 } } });
    else if (message.method === "shutdown" && process.argv.includes("--exit-on-shutdown")) process.exit(0);
    else if (message.method === "shutdown") send({ jsonrpc: "2.0", id: message.id, result: null });
    else if (message.method === "exit") process.exit(0);
    else if (message.method === "textDocument/didOpen" || message.method === "textDocument/didChange") push(message.params);
    else if (message.method === "test/crash") {
      process.stderr.write("fake server: going down\n");
      process.exit(3);
    }
  }
}
