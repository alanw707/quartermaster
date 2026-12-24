/**
 * What a command does, in a few plain words, read from the command itself: for the app to show when the model
 * gave no `summary` (docs/adr/0034). No request is made. The words are a guess from well-known commands, so the
 * command stays a click away, and they are never shown where the developer is asked to allow it.
 */

/** A command split into its statements at `;`, `&&`, `||` and line breaks, outside quotes. */
export function statements(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      current += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    const pair = command.slice(i, i + 2);
    if (pair === "&&" || pair === "||" || ch === ";" || ch === "\n") {
      out.push(current);
      current = "";
      if (pair === "&&" || pair === "||") i++;
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((statement) => statement.trim()).filter((statement) => statement !== "");
}

/** The arguments of a statement: quotes taken off, options and what follows a pipe left out. */
function operands(rest: string): string[] {
  const found = rest.split(/\s*[|>]/)[0]!.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const out: string[] = [];
  for (let i = 0; i < found.length; i++) {
    const word = found[i]!;
    // An option that names the path is stepped over; any other takes its value with it when that is a number.
    if (/^-(?:literal)?path$|^-filepath$/i.test(word)) continue;
    if (word.startsWith("-")) {
      if (/^\d+$/.test(found[i + 1] ?? "")) i++;
      continue;
    }
    out.push(word.replace(/^["']|["']$/g, ""));
  }
  return out;
}

/** A path's last part, when it is a plain one: a name built from variables says nothing. */
function nameOf(path: string | undefined): string | undefined {
  const last = path?.split(/[\\/]/).filter(Boolean).pop();
  return last && !/[$(){}*?,;`@]/.test(last) && last.length <= 60 ? last : undefined;
}

/** How much a statement says about why a command is run: what changes something first, what only prints last. */
const CHANGES = 4, WORKS = 3, WAITS = 2, LOOKS = 1;
type Rule = [RegExp, number, string | ((rest: string) => string | undefined)];

const on = (verb: string, otherwise: string) => (rest: string) => { const name = nameOf(operands(rest)[0]); return name ? `${verb} ${name}` : otherwise; };
const seconds = (n: number) => (n >= 120 && n % 60 === 0 ? `${n / 60} minutes` : n === 1 ? "a second" : `${n} seconds`);

/** Each matched at the start of a statement; the text after the match goes to the words. */
const RULES: Rule[] = [
  [/^(?:remove-item|rm|del|rmdir|ri|erase)\b/i, CHANGES + 1, on("Delete", "Delete files")],
  [/^git\s+(?:-\S+\s+\S+\s+)*reset\b.*--hard/i, CHANGES + 1, "Throw away local changes"],
  [/^git\s+(?:-\S+\s+\S+\s+)*clean\b/i, CHANGES + 1, "Delete files Git does not track"],
  [/^git\s+(?:-\S+\s+\S+\s+)*push\b/i, CHANGES + 1, "Push the commits"],
  [/^gh\s+pr\s+merge\b/i, CHANGES + 1, "Merge the pull request"],
  [/^(?:stop-process|taskkill|kill)\b/i, CHANGES + 1, "Stop a running process"],
  [/^gh\s+pr\s+create\b/i, CHANGES, "Open a pull request"],
  [/^gh\s+pr\s+(?:edit|comment|review|close|ready)\b/i, CHANGES, "Update the pull request"],
  [/^gh\s+release\s+(?:create|upload|edit|delete)\b/i, CHANGES + 1, "Change a GitHub release"],
  [/^git\s+(?:-\S+\s+\S+\s+)*commit\b/i, CHANGES, "Commit the changes"],
  [/^(?:git\s+(?:-\S+\s+\S+\s+)*(?:merge|rebase|cherry-pick))\b/i, CHANGES, "Combine branches"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:checkout|switch)\b/i, CHANGES, "Switch branches"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:pull|fetch|clone)\b/i, WORKS, "Get the latest changes"],
  [/^git\s+(?:-\S+\s+\S+\s+)*worktree\b/i, WORKS, "Manage worktrees"],
  [/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test\S*|(?:npx|bunx)\s+(?:jest|vitest|playwright)|pytest|(?:python\S*|py)\s+-m\s+(?:pytest|unittest)|(?:cargo|go|dotnet)\s+test|invoke-pester)\b/i, WORKS + 1, "Run the tests"],
  [/^(?:(?:npx|bunx)\s+)?tsc\b|^(?:bun|npm|pnpm|yarn)\s+run\s+(?:typecheck|types?)\b/i, WORKS, "Check the types"],
  [/^(?:(?:npx|bunx)\s+)?(?:eslint|prettier|biome|ruff)\b|^(?:bun|npm|pnpm|yarn)\s+run\s+(?:lint|format)\b/i, WORKS, "Check the code style"],
  [/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?build\S*|(?:cargo|dotnet|go)\s+build|msbuild|make)\b/i, WORKS + 1, "Build the project"],
  [/^(?:(?:bun|npm|pnpm|yarn)\s+(?:install|ci|i|add)|pip3?\s+install|dotnet\s+restore)\b/i, WORKS, "Install the dependencies"],
  [/^(?:bun|npm|pnpm|yarn)\s+run\s+(?=[\w:.-]+)/i, WORKS, (rest) => { const [name] = operands(rest); return name ? `Run the ${name} script` : undefined; }],
  [/^gh\s+(?:pr\s+checks|run)\b/i, WORKS, "See how the GitHub checks are going"],
  [/^gh\s+pr\b/i, LOOKS + 1, "Look at the pull request"],
  [/^gh\s+issue\b/i, LOOKS + 1, "Look at an issue"],
  [/^gh\b/i, LOOKS + 1, "Ask GitHub"],
  [/^az\b/i, WORKS, "Ask Azure"],
  [/^docker\b/i, WORKS, "Work with Docker"],
  [/^(?:node|bun|python\S*|py|deno|tsx|ts-node|npx|bunx|pwsh|powershell(?:\.exe)?|bash|sh)\b/i, WORKS, (rest) => {
    const file = operands(rest).find((word) => /\.(?:[cm]?[jt]sx?|py|ps1|sh)$/i.test(word));
    const name = nameOf(file);
    return name ? `Run ${name}` : /\s-(?:e|c|command|-eval)\b|^\s*-\s*$/i.test(rest) ? "Run a short script" : undefined;
  }],
  [/^(?:start-process|start)(?![\w-])/i, WORKS, (rest) => { const name = nameOf(/[^\s'",]+\.(?:[cm]?[jt]sx?|py|ps1|sh)(?=['",\s]|$)/i.exec(rest)?.[0] ?? operands(rest)[0]); return name ? `Start ${name}` : "Start a program"; }],
  [/^(?:invoke-webrequest|invoke-restmethod|iwr|irm|curl(?:\.exe)?|wget)\b/i, WORKS, (rest) => { const host = /https?:\/\/([\w.-]+)/i.exec(rest)?.[1]; return host ? `Fetch from ${host}` : "Fetch a web address"; }],
  [/^(?:set-content|add-content|out-file)\b/i, CHANGES, on("Write", "Write a file")],
  [/^(?:copy-item|cp|copy)\b/i, CHANGES, on("Copy", "Copy files")],
  [/^(?:move-item|mv|move|rename-item|ren)\b/i, CHANGES, on("Move", "Move files")],
  [/^(?:new-item|mkdir|md)\b/i, WORKS, on("Create", "Create a file or folder")],
  [/^wait-process\b/i, WAITS, "Wait for a process to finish"],
  [/^(?:start-sleep|sleep)\b/i, WAITS, (rest) => { const n = /(\d+)/.exec(rest)?.[1]; return n && !/-m(?:illi\w*)?\b/i.test(rest) ? `Wait ${seconds(Number(n))}` : "Wait a moment"; }],
  [/^(?:get-content|gc|cat|type)\b(?=.*-(?:tail|last)\b)|^tail\b|^(?:get-content|gc|cat|type)\b(?=.*select-object\s+-last)/i, LOOKS + 0.5, on("Read the end of", "Read the end of a file")],
  [/^(?:get-content|gc|cat|type|head)\b/i, LOOKS + 0.5, on("Read", "Read a file")],
  [/^(?:select-string|sls|rg|grep|findstr)\b/i, LOOKS + 0.5, "Search the files"],
  [/^(?:get-childitem|gci|dir|ls)\s+env:/i, LOOKS, "Check the environment variables"],
  [/^(?:get-childitem|gci|dir|ls|tree)\b/i, LOOKS, on("List the files in", "List the files")],
  [/^git\s+(?:-\S+\s+\S+\s+)*status\b/i, LOOKS + 0.5, "See what has changed"],
  [/^git\s+(?:-\S+\s+\S+\s+)*diff\b/i, LOOKS + 0.5, "Compare the changes"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:log|show|blame|reflog)\b/i, LOOKS + 0.5, "Look through the history"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:branch|rev-parse|remote|config|ls-files)\b/i, LOOKS, "Look at the repository"],
  [/^test-path\b/i, LOOKS, on("Check for", "Check whether a file exists")],
  [/^(?:get-process|ps|tasklist|get-ciminstance\s+win32_process)\b/i, LOOKS, "See what is running"],
  [/^(?:\[(?:system\.)?environment\]::getenvironmentvariable|\$env:\w+\s*$|printenv|env)\b/i, LOOKS, "Check the environment variables"],
  [/^(?:get-command|gcm|where\.exe|which)\b/i, LOOKS, "Find a program"],
  [/^(?:get-date|date)\b/i, 0.5, "Check the time"],
];

/** Runs of blocks that wait for something: what they wait for is in the condition, not in any one statement. */
function waitingLoop(command: string): string | undefined {
  if (!/\b(?:while|until|do|for)\b/i.test(command) || !/\b(?:start-sleep|sleep)\b/i.test(command)) return undefined;
  if (/\bgh\s+(?:pr\s+checks|run)\b/i.test(command)) return "Wait for the GitHub checks";
  if (/\b(?:get-process|hasexited|wait-process)\b/i.test(command)) return "Wait for a process to finish";
  const file = /\btest-path\s+(?:-(?:literal)?path\s+)?("[^"]*"|'[^']*'|[^\s)]+)/i.exec(command)?.[1];
  if (file) return `Wait for ${nameOf(file.replace(/^["']|["']$/g, "")) ?? "a file"} to appear`;
  if (/\b(?:get-content|select-string|tail)\b/i.test(command)) return "Wait for new output";
  if (/\b(?:invoke-webrequest|invoke-restmethod|curl|test-netconnection)\b/i.test(command)) return "Wait for a server to answer";
  return "Wait and check again";
}

/** Statements that only set up or print what others found. */
const INCIDENTAL = /^(?:cd|set-location|sl|pushd|popd|exit|return|write-output|write-host|echo|out-null|\}|\{|try|catch|finally|else|param|set-strictmode|\$(?!env:)[\w:]+(?:\.\w+)*\s*$|\$\w*preference\b)/i;

/**
 * What `command` does, in words; undefined for a single command no rule knows, which says it best itself.
 * Of several statements the one that matters most is told, and first of all one that deletes or sends something.
 */
export function commandWords(command: string): string | undefined {
  const all = statements(command);
  // Files the script made for itself in the temporary folder: taking them away again is not what it is for.
  const own = new Set([...command.matchAll(/(\$[\w:]+)\s*=[^;\n]*(?:\$env:te?mp\b|gettemp|new-temporaryfile|mktemp)/gi)].map((found) => found[1]!.toLowerCase()));
  let best: { weight: number; words: string } | undefined;
  for (const whole of all) {
    // What a variable is given, a condition holds or a block starts with is work as much as a statement of its own.
    const bare = whole.replace(/^(?:\$[\w:]+(?:\.\w+)*\s*\+?=\s*|(?:if|foreach|while|try|do|else|finally)\b[^{]*\{\s*|[({&@!]\s*|\}\s*)+/i, "")
      // A program given by its path is known by its name.
      .replace(/^(["'])(?:[^"']*[\\/])?([\w.-]+?)(?:\.exe|\.cmd)?\1/i, "$2").replace(/^\S*[\\/]([\w.-]+?)(?:\.exe|\.cmd)?(?=\s|$)/i, "$1");
    if (/^(?:remove-item|rm|del|ri)\b/i.test(bare) && own.has(/\$[\w:]+/.exec(bare)?.[0].toLowerCase() ?? "")) continue;
    for (const [pattern, weight, words] of RULES) {
      const found = pattern.exec(bare);
      if (!found) continue;
      const said = typeof words === "string" ? words : words(bare.slice(found[0].length));
      if (said && (!best || weight > best.weight)) best = { weight, words: said };
      break;
    }
  }
  const waits = waitingLoop(command);
  if (waits && (!best || best.weight < CHANGES)) return waits;
  if (best) return best.words;
  const work = all.filter((statement) => !INCIDENTAL.test(statement));
  // One plain command is its own best description; a script's first line is not.
  return work.length > 1 || (work.length === 1 && /^[$[(@{]|^(?:if|for|foreach|while|try|do|switch|function)\b/i.test(work[0]!)) ? "Run a short script" : undefined;
}
