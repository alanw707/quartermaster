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

test("nothing hides what a script changes: not a pipe, a familiar command beside it, another shell or a mild name", () => {
  const cases: [string, string][] = [
    ["Get-ChildItem *.log | Remove-Item", "Delete files"],
    ["Get-Content x | Set-Content y.txt", "Write y.txt"],
    ["Get-Content a.txt; [IO.File]::Delete('x')", "Change files"],
    ["$x = Get-Content $env:TEMP/list.txt; Remove-Item $x", "Delete files"],
    ["cmd /c rmdir /s /q build", "Delete build"],
    ["bash -c 'rm -rf dist'", "Delete dist"],
    ["powershell -Command \"Remove-Item dist\"", "Delete dist"],
    ["sudo rm -rf dist", "Delete dist"],
    ["find . -name '*.tmp' -delete", "Delete files"],
    ["git status; terraform destroy -auto-approve", "Run terraform destroy"],
    ["bun test; terraform apply", "Run the tests and more"],
    ["cd x; npm publish; git status", "Publish a package"],
    ["git checkout -- .", "Throw away local changes"],
    ["git branch -D feature", "Delete a branch or tag"],
    ["git status; git stash drop", "Drop stashed changes"],
    ["gh repo delete a/b", "Delete something on GitHub"],
    ["docker rm -f web", "Stop or delete containers"],
    ["Invoke-RestMethod -Method Delete https://api.example.com/items/1", "Send a delete request to api.example.com"],
    ["Invoke-RestMethod -Method Post https://api.example.com/items", "Send data to api.example.com"],
    ["Get-Date; Stop-Service sql", "Run Stop-Service"],
  ];
  for (const [command, words] of cases) expect([command, commandWords(command)]).toEqual([command, words]);
});

test("text a script carries, and its comments, are not commands it runs", () => {
  expect(commandWords("@'\ngit push\nrm -rf x\n'@ | Set-Content notes.txt")).toBe("Write notes.txt");
  expect(commandWords("cat > a.sh <<'EOF'\nrm -rf x\nEOF\nbun test")).toBe("Run the tests");
  expect(commandWords("Start-Sleep 4; 'slept'")).toBe("Wait 4 seconds");
  expect(commandWords("$env:QM_CLI = 'qm.exe'; bun test")).toBe("Run the tests");
  expect(commandWords("# git push comes later\ngit status")).toBe("See what has changed");
});

test("a very long or odd script is read at once", () => {
  const at = performance.now();
  for (const command of ["$a = ".repeat(20_000), "if (".repeat(20_000), "a | ".repeat(20_000), "'".repeat(50_001)]) commandWords(command);
  expect(performance.now() - at).toBeLessThan(1000);
});

test("one plain command that no rule knows says it best itself", () => {
  for (const command of ["terraform plan", "echo arbitrary", "Write-Output 'hello'; exit 3", ""]) expect(commandWords(command)).toBeUndefined();
});
