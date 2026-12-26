import fs from 'node:fs';
function patch(p,fn){const s=fs.readFileSync(p,'utf8');fs.writeFileSync(p,fn(s))}
patch('src/output-profile.ts',s=>s.replace('/** Count serialized',`// Drop the enclosing quotes, keeping the JSON escaping used in the argument total.
const escapedLength = (text: string) => JSON.stringify(text).length - 2;

/** Count nonblank, unchanged lines at either edge once, even for identical edits. */
function sharedEdgeLines(before: string, after: string): number {
  const a = before.split("\\n"), b = after.split("\\n");
  const limit = Math.min(a.length, b.length);
  let prefix = 0, suffix = 0, lines = 0;
  while (prefix < limit && a[prefix] === b[prefix]) {
    if (a[prefix]!.trim()) lines++;
    prefix++;
  }
  while (suffix < limit - prefix && a.at(-1 - suffix) === b.at(-1 - suffix)) {
    if (a.at(-1 - suffix)!.trim()) lines++;
    suffix++;
  }
  return lines;
}

/** Count serialized`).replaceAll('mixed','outputWithLocalEstimates').replace('let calls = 0,','let repeatedLines = 0, calls = 0,').replace('        edits++;','        edits++;\n        repeatedLines += sharedEdgeLines(args.oldText, args.newText);').replace(/JSON.stringify\((args\.\w+)\).length - 2/g,'escapedLength($1)').replace('return { reported,','return { repeatedLines, reported,').replace('let reported = 0,','let reportedTurns = 0, reported = 0,').replace('if (typeof output !== "number") continue;', 'if (typeof output !== "number" || event.requests === 0) continue;').replace('} else reported += output;', '} else {\n        reportedTurns++;\n        reported += output;\n      }').replace('return { repeatedLines,','return { reportedTurns, repeatedLines,'))
patch('ui/components/output-details.tsx',s=>s.replace('const { reported, mixed,','const { reportedTurns, repeatedLines, reported, outputWithLocalEstimates,').replace('{count(reported)} reported output tokens','{reportedTurns ? `${count(reported)} reported output tokens` : "No fully reported turns"}').replace('count(mixed)','count(outputWithLocalEstimates)').replace('from turns with local estimates','output tokens from turns with local estimates').replace('New edit and write content','Replacement and write content').replace('{chars.oldText > chars.replacement && <p>Existing text outweighs new content. Check whether shorter unique edits would work.</p>}',`{repeatedLines > 0 && <p>{count(repeatedLines)} unchanged {repeatedLines === 1 ? "line" : "lines"} repeated at edit boundaries. Check whether shorter edits would still match uniquely.</p>}`))
patch('ui/views/usage.tsx',s=>s.replace('{cost.turns.length > 0 && <OutputDetails key={id} id={id} />}','<OutputDetails key={id} id={id} />'))
patch('ui/components/tree-total.tsx',s=>s.replace('total: { costText: string }','total: CostReport["total"]').replace('<td>{s.total.costText}</td>',`<td>{s.total.costText}<br />{count(s.total.tokens.output)} output tokens{s.turns.some(t => t.countedLocally) && " (includes estimates)"}</td>`))
patch('test/output-profile.test.ts',s=>s.replace('mixed: 11','outputWithLocalEstimates: 11').replace('test("tree output',`test("counts shared edit edges once without counting blank lines or matching interior lines", () => {
  const edit = (oldText: string, newText: string) => ({ type: "toolCall", name: "edit", arguments: { oldText, newText } });
  const content = [
    edit("a\\r\\nb\\r\\nc", "a\\r\\nchanged\\r\\nc"),
    edit("a\\n\\nb", "a\\n\\nb"),
    edit("x\\nshared\\ny", "z\\nshared\\nn"),
    edit("a\\na", "a"),
  ];
  expect(outputProfile(record({ type: "assistant_message", message: { content } })).repeatedLines).toBe(5);
});

test("tree output`))
