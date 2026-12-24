/**
 * What a command does, in a few plain words, read from the command itself: for the app to show when the model
 * gave no `summary` (docs/adr/0034). No request is made. The words are a guess from well-known commands, so the
 * command stays a click away, and they are never shown where the developer is asked to allow it.
 */

/** `text` split where `cut` says a separator of some length starts, outside quotes. A character at a time, so no text is slow. */
function split(text: string, cut: (at: number) => number): string[] {
  const out: string[] = [];
  let quote: string | undefined;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === "'" || ch === '"') quote = ch;
    else {
      const length = cut(i);
      if (length === 0) continue;
      out.push(text.slice(from, i));
      i += length - 1;
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.map((part) => part.trim()).filter((part) => part !== "");
}

/** A command split into its statements at `;`, `&&`, `||` and line breaks, outside quotes. */
export const statements = (command: string): string[] =>
  split(command, (at) => (command.startsWith("&&", at) || command.startsWith("||", at) ? 2 : command[at] === ";" || command[at] === "\n" ? 1 : 0));

/** The arguments of a statement: quotes taken off, options and what follows a pipe left out. */
function operands(rest: string): string[] {
  const found = rest.split(/\s*[|>]/)[0]!.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const out: string[] = [];
  for (let i = 0; i < found.length; i++) {
    const word = found[i]!;
    // An option that names the path is stepped over; any other takes its value with it when that is a number.
    if (/^-(?:literal)?path$|^-filepath$|^\/\w$/i.test(word)) continue;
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

/** " to example.com", when an address is given. */
const toHost = (rest: string) => { const host = /https?:\/\/([\w.-]+)/i.exec(rest)?.[1]; return host ? ` to ${host}` : ""; };

/** Each matched at the start of a statement; the text after the match goes to the words. */
const RULES: Rule[] = [
  // What cannot be taken back, and what leaves this computer: above the plainer uses of the same programs.
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:checkout\s+(?:\S+\s+)?(?:--\s|\.(?:\s|$))|restore\b(?!.*--staged))/i, CHANGES + 1, "Throw away local changes"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:branch\s+(?:-d\b|--delete)|tag\s+(?:-d\b|--delete))/i, CHANGES + 1, "Delete a branch or tag"],
  [/^git\s+(?:-\S+\s+\S+\s+)*stash\s+(?:drop|clear)\b/i, CHANGES + 1, "Drop stashed changes"],
  [/^gh\s+\w+\s+delete\b/i, CHANGES + 1, "Delete something on GitHub"],
  [/^(?:docker|podman)\s+(?:\w+\s+)?(?:rm|rmi|prune|kill|stop|down)\b/i, CHANGES + 1, "Stop or delete containers"],
  [/^(?:kubectl|helm|az|aws|gcloud)\b.*\s(?:delete|destroy|uninstall|remove|rm)\b/i, CHANGES + 1, "Delete cloud resources"],
  [/^(?:npm|bun|pnpm|yarn|cargo|dotnet\s+nuget|docker)\s+(?:publish|push)\b/i, CHANGES + 1, "Publish a package"],
  [/^(?:invoke-webrequest|invoke-restmethod|iwr|irm|curl|wget)\b(?=.*(?:-method|-x|--request)\s+["']?delete\b)/i, CHANGES + 1, (rest) => `Send a delete request${toHost(rest)}`],
  [/^(?:invoke-webrequest|invoke-restmethod|iwr|irm|curl|wget)\b(?=.*(?:(?:-method|-x|--request)\s+["']?(?:post|put|patch)\b|\s(?:-d|--data\S*|-body|-f|--form)\s))/i, CHANGES, (rest) => `Send data${toHost(rest)}`],
  [/^find\b(?=.*\s-(?:delete\b|exec\s+rm\b))/i, CHANGES + 1, "Delete files"],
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
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:add|init)\b/i, LOOKS, "Prepare a commit"],
  [/^git\s+(?:-\S+\s+\S+\s+)*status\b/i, LOOKS + 0.5, "See what has changed"],
  [/^git\s+(?:-\S+\s+\S+\s+)*diff\b/i, LOOKS + 0.5, "Compare the changes"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:log|show|blame|reflog)\b/i, LOOKS + 0.5, "Look through the history"],
  [/^git\s+(?:-\S+\s+\S+\s+)*(?:branch|rev-parse|remote|config|ls-files)\b/i, LOOKS, "Look at the repository"],
  [/^test-path\b/i, LOOKS, on("Check for", "Check whether a file exists")],
  [/^(?:get-process|ps|tasklist|get-ciminstance\s+win32_process)\b/i, LOOKS, "See what is running"],
  [/^(?:\[(?:system\.)?environment\]::getenvironmentvariable|\$env:\w+\s*$|printenv|env)\b/i, LOOKS, "Check the environment variables"],
  [/^(?:get-command|gcm|where\.exe|which)\b/i, LOOKS, "Find a program"],
  [/^(?:get-date|date)\b/i, 0.5, "Check the time"],
  // PowerShell's own verbs say what a command it has no rule for does.
  [/^(?=(?:remove|clear|uninstall|disable|stop|reset|format|revoke)-(?!table|list|wide|custom|hex)\w+)/i, CHANGES + 1, (rest) => `Run ${/^[\w-]+/.exec(rest)![0]}`],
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

/** Statements that only set up, or print or shape what others found: nothing to tell of. */
const INCIDENTAL = /^(?:$|[$\["'(@#}]|\d|(?:cd|chdir|set-location|sl|pushd|popd|exit|return|break|continue|echo|printf|true|set|export|source|local|shift|sort|uniq|wc|cut|tr|awk|xargs|head|tail|select|where|foreach|measure|tee|ft|fl|if|then|fi|for|do|done|while|until|try|catch|finally|else|elseif|elif|switch|function|param|in|using)(?![\w-])|(?:write|format|select|sort|where|foreach|measure|convertto|convertfrom|out|get|test|join|split|resolve|compare|group|import|wait)-\w+|new-object|set-strictmode|add-type)/i;

/** What may stand before the work of a statement: a variable it is kept in, a condition, the start of a block. */
const PREFIX = /^(?:\$[\w:]+(?:\.\w+)*\s*\+?=\s*|(?:if|foreach|foreach-object|where-object|while|until|try|do|else|finally|%)(?![\w-])[^{]*\{\s*|(?:if|while|until|then|do|else|sudo|time|env|call)\s+(?!\()|cmd(?:\.exe)?\s+\/[ck]\s+|[({&@!]\s*|\}\s*)/i;

/** A statement's work, without what stands before it; a program given by its path is known by its name. */
function workOf(statement: string): string {
  let bare = statement;
  let called = false;
  // One at a time and not many: a real statement has two or three.
  for (let n = 0; n < 12; n++) {
    const found = PREFIX.exec(bare);
    if (!found) break;
    called ||= found[0].trimEnd().endsWith("&");
    bare = bare.slice(found[0].length);
  }
  // Text in quotes is only text, unless `&` runs it.
  if (!called && /^["']/.test(bare)) return "";
  return bare
    .replace(/^(["'])(?:[^"']*[\\/])?([\w.-]+?)(?:\.exe|\.cmd)?\1/i, "$2")
    .replace(/^[^\s"'|]*[\\/]([\w.-]+?)(?:\.exe|\.cmd)?(?=\s|$)/i, "$1");
}

/** A statement's parts, split at each `|` outside quotes. */
const pipeline = (statement: string): string[] => split(statement, (at) => (statement[at] === "|" ? 1 : 0));

/** Changes made through .NET, which no command's name shows. */
const DOTNET_CHANGE = /\]::(?:delete|move|copy|replace|create\w*|write\w*|append\w*)\s*\(/i;
/** A temporary file a script makes a path for: only then is taking it away again no news. A list read from there is not one. */
const OWN_FILE = /(\$[\w:]+)\s*=\s*(?:\(?\s*join-path\s+(?:-path\s+)?["']?\$env:te?mp\b|["']?\$env:te?mp[\\/]|\[[\w.]+\]::gettempfilename|\(?\s*new-temporaryfile|["']?\$\(mktemp)/gi;
/** More than looking, less than waiting: a program no rule knows may do anything, so it is told before what only looks. */
const UNKNOWN = 1.9;

type Told = { weight: number; words: string };

function read(command: string): { best?: Told; unknown: number; plain: boolean } {
  // Text a script carries (a here-string, a heredoc) and its comments are not commands it runs.
  const code = command
    .replace(/@(['"])[ \t]*\r?\n[\s\S]*?\r?\n\1@/g, "''")
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, "")
    .replace(/^\s*#.*$/gm, "");
  const own = new Set([...code.matchAll(OWN_FILE)].map((found) => found[1]!.toLowerCase()));
  const all = statements(code);
  let best: Told | undefined;
  let unknown = 0;
  let plain = false;
  const tell = (told: Told) => { if (!best || told.weight > best.weight) best = told; };
  for (const statement of all) {
    if (DOTNET_CHANGE.test(statement)) tell({ weight: CHANGES + 1, words: "Change files" });
    pipeline(statement).forEach((part, n) => {
      const bare = workOf(part);
      // A command given to another shell is what is run.
      const inner = /^(?:bash|sh|zsh|pwsh|powershell)(?:\.exe)?\s+(?:-\S+\s+)*?-(?:c|command)\s+(["'])([\s\S]+)\1\s*$/i.exec(bare)?.[2];
      if (inner) {
        const within = read(inner);
        unknown += within.unknown;
        if (within.best) return tell(within.best);
      }
      if (/^(?:remove-item|rm|del|ri)\b/i.test(bare) && own.has(/\$[\w:]+/.exec(bare)?.[0].toLowerCase() ?? "")) return;
      for (const [pattern, weight, words] of RULES) {
        const found = pattern.exec(bare);
        if (!found) continue;
        const said = typeof words === "string" ? words : words(bare.slice(found[0].length));
        // Past the first `|`, only what changes something is news: the rest shapes what came before it.
        if (said && (n === 0 || weight >= CHANGES)) return tell({ weight, words: said });
        if (said) return;
        break;
      }
      if (INCIDENTAL.test(bare) || (n > 0 && !/^[a-z]/i.test(bare))) return;
      const name = /^[a-z][\w.-]*(?:\s+[a-z][\w:-]*(?=\s|$))?/i.exec(bare)?.[0];
      if (!name) return;
      unknown++;
      plain ||= all.length === 1 && n === 0;
      tell({ weight: UNKNOWN, words: `Run ${name.replace(/\s+/g, " ")}` });
    });
  }
  return { best, unknown, plain };
}

const known = new Map<string, string | undefined>();

/**
 * What `command` does, in words; undefined for a single command no rule knows, which says it best itself.
 * Of several statements the one that matters most is told, and first of all one that deletes or sends something.
 * Where a program no rule knows runs beside it, "and more" says there is something else to look at.
 */
export function commandWords(command: string): string | undefined {
  // The same commands are asked about at each drawing of a conversation.
  if (known.has(command)) return known.get(command);
  if (known.size > 2000) known.clear();
  const words = wordsFor(command);
  known.set(command, words);
  return words;
}

function wordsFor(command: string): string | undefined {
  const { best, unknown, plain } = read(command);
  const waits = waitingLoop(command);
  if (waits && (!best || best.weight < CHANGES)) return waits;
  if (best) {
    if (best.weight === UNKNOWN) return plain ? undefined : best.words + (unknown > 1 ? " and more" : "");
    return best.words + (unknown > 0 ? " and more" : "");
  }
  const work = statements(command).filter((statement) => !/^(?:cd|set-location|exit|return|write-output|write-host|echo|printf)\b|^#|^\$(?!env:)[\w:]+(?:\.\w+)*\s*$/i.test(statement));
  // One plain command is its own best description; a script's first line is not.
  return work.length > 1 || (work.length === 1 && /^[$[(@{'"]|^(?:if|for|foreach|while|try|do|switch|function)\b/i.test(work[0]!)) ? "Run a short script" : undefined;
}
