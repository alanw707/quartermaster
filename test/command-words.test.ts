import { expect, test } from "bun:test";
import { commandWords } from "../src/command-words.ts";

/** What a command is shown as when the model gave no summary (ADR-0034): its purpose, not its first line. */
test("a script is told by what matters in it, wherever that stands", () => {
  const cases: [string, string][] = [
    // As a developer photographed them: "Ran $p.Id +2 more" and "Ran Get-Date +1 more".
    ["$p = Start-Process node -ArgumentList '--experimental-strip-types','.quartermaster/autopilot.ts' -PassThru\n$p.Id\nGet-Date", "Start autopilot.ts"],
    ["Get-Date; Get-Process -Id 123", "See what is running"],
    ["Start-Sleep 110; Get-Content .quartermaster/pr-autopilot.jsonl -Tail 5", "Wait 110 seconds"],
    ["cd C:\\wt\\App; $end=(Get-Date).AddMinutes(30); while((Get-Date) -lt $end -and (Get-Process -Id 2)){Start-Sleep 5}", "Wait for a process to finish"],
    ["Get-Content .quartermaster/pr-autopilot.jsonl -Tail 5", "Read the end of pr-autopilot.jsonl"],
    ["node --experimental-strip-types .quartermaster/autopilot.ts --pr 67105", "Run autopilot.ts"],
    ["$log = Join-Path $env:TEMP 'x.log'; bun test *> $log; Get-Content $log -Tail 32; Remove-Item $log", "Run the tests"],
    ["& 'C:\\Program Files\\Git\\cmd\\git.exe' status", "See what has changed"],
    ["$r = Invoke-RestMethod https://dev.azure.com/x; $r.value | Format-Table", "Fetch from dev.azure.com"],
    ["while (-not (Test-Path 'out/done.txt')) { Start-Sleep -Milliseconds 100 }", "Wait for done.txt to appear"],
    ["for i in 1 2 3; do gh pr checks 5; sleep 10; done", "Wait for the GitHub checks"],
    ["$p=[Diagnostics.Process]::GetCurrentProcess(); $x=1; $p.Id", "Run a short script"],
  ];
  for (const [command, words] of cases) expect([command, commandWords(command)]).toEqual([command, words]);
});

test("what deletes or sends something is told first, whatever else the script does", () => {
  expect(commandWords("bun run build; Remove-Item -Recurse -Force src")).toBe("Delete src");
  expect(commandWords("git add -A && git commit -m 'x' && git push")).toBe("Push the commits");
  expect(commandWords("Remove-Item $target -Recurse; bun test")).toBe("Delete files");
  expect(commandWords("while ($true) { git push; Start-Sleep 5 }")).toBe("Push the commits");
  expect(commandWords("git reset --hard; bun test")).toBe("Throw away local changes");
});

test("one plain command that no rule knows says it best itself", () => {
  for (const command of ["terraform plan", "echo arbitrary", "Write-Output 'hello'; exit 3", ""]) expect(commandWords(command)).toBeUndefined();
});
