/**
 * Where a JSON text stops being valid, for an error a person can act on.
 * `JSON.parse` says what it expected but not where, so a text it refuses is
 * read again here by a strict scanner that only tracks its position.
 */
export type JsonFault = { line: number; column: number; reason: string };

/** The first fault in `text`, counted from line 1 and column 1; undefined when it is valid JSON. */
export function jsonFault(text: string): JsonFault | undefined {
  let at = 0;
  class Fault extends Error {}
  const fail = (reason: string): never => {
    throw Object.assign(new Fault(reason), { at });
  };
  const space = () => {
    while (at < text.length && " \t\r\n".includes(text[at]!)) at++;
  };
  const describe = () => (at >= text.length ? "the text ended" : `found ${JSON.stringify(text[at])}`);
  const expect = (char: string, what: string) => {
    space();
    if (text[at] !== char) fail(`expected ${what}, ${describe()}`);
    at++;
  };
  const string = () => {
    at++; // the opening quote
    while (true) {
      if (at >= text.length) fail("a string is not closed");
      const char = text[at]!;
      if (char === '"') {
        at++;
        return;
      }
      if (char < " ") fail("a string holds a control character; write it escaped, such as \\n");
      if (char === "\\") {
        const next = text[at + 1];
        if (next === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) fail("a \\u escape needs four hex digits");
          at += 6;
          continue;
        }
        if (next === undefined || !'"\\/bfnrt'.includes(next)) fail("a string has an unknown escape");
        at += 2;
        continue;
      }
      at++;
    }
  };
  const value = (): void => {
    space();
    const char = text[at];
    if (char === "{") {
      at++;
      space();
      if (text[at] === "}") {
        at++;
        return;
      }
      while (true) {
        space();
        if (text[at] !== '"') fail(`expected a key in double quotes, ${describe()}`);
        string();
        expect(":", '":" after the key');
        value();
        space();
        if (text[at] === ",") {
          at++;
          continue;
        }
        if (text[at] === "}") {
          at++;
          return;
        }
        fail(`expected "," or "}", ${describe()}`);
      }
    }
    if (char === "[") {
      at++;
      space();
      if (text[at] === "]") {
        at++;
        return;
      }
      while (true) {
        value();
        space();
        if (text[at] === ",") {
          at++;
          continue;
        }
        if (text[at] === "]") {
          at++;
          return;
        }
        fail(`expected "," or "]", ${describe()}`);
      }
    }
    if (char === '"') return string();
    for (const word of ["true", "false", "null"]) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return;
      }
    }
    const number = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(at));
    if (number) {
      at += number[0].length;
      return;
    }
    fail(`expected a value, ${describe()}`);
  };

  try {
    value();
    space();
    if (at < text.length) fail(`expected the end of the text, ${describe()}`);
    return undefined;
  } catch (error) {
    if (!(error instanceof Fault)) throw error;
    const offset = (error as Fault & { at: number }).at;
    const before = text.slice(0, offset).split("\n");
    return { line: before.length, column: before.at(-1)!.length + 1, reason: error.message };
  }
}
