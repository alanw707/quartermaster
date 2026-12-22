# A real repository: a copy of Quartermaster with its node_modules. What setting it up costs, and whether its own tools work inside.
$ErrorActionPreference = 'Stop'; Add-Type -Path "$PSScriptRoot\Sandbox.cs"
$dir = "D:\Git\qm-sandbox-run\real-$(Get-Date -Format HHmmss)"; $null = New-Item -ItemType Directory "$dir\temp"
git clone -q D:\Git\qm-yolo "$dir\project"; robocopy D:\Git\qm-yolo\node_modules "$dir\project\node_modules" /E /NFL /NDL /NJH /NJS /NP | Out-Null
"files: $((Get-ChildItem "$dir\project" -Recurse -File -Force).Count)"
$w = [Diagnostics.Stopwatch]::StartNew(); foreach ($d in 'project','temp') { $null = icacls "$dir\$d" /grant "$($env:USERNAME):(OI)(CI)F" /T /Q; $null = icacls "$dir\$d" /setintegritylevel '(OI)(CI)L' /T /Q }; "opening the folder to the sandbox: $($w.ElapsedMilliseconds) ms"
$envs = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase); foreach ($v in Get-ChildItem env:) { $envs[$v.Name] = $v.Value }; foreach ($t in 'TEMP','TMP') { $envs[$t] = "$dir\temp" }
$bun = (Get-Command bun).Source
foreach ($m in 'none','low') { foreach ($c in @("`"$bun`" run typecheck", "`"$bun`" test --timeout 60000 ./test/tools.test.ts ./test/settings.test.ts ./test/checkpoints.test.ts ./test/prompts.test.ts", "git status --short", "git commit --allow-empty -qm x", "npm --version", "`"$bun`" install --frozen-lockfile", "powershell -NoProfile -Command `"Set-Content '$env:USERPROFILE\qm-sandbox-should-not-exist.txt' x`"", "reg add HKCU\Software\QmSandboxTest /f")) {
  if ($m -eq 'none' -and $c -match 'Set-Content|reg add') { continue }
  $w.Restart(); $r = @([Sandbox]::Run($m, '', [string[]]@(), $(if ($c -like 'npm*') { "cmd /c $c" } else { $c }), "$dir\project", $envs, 240000) -split "`r?`n" | Where-Object { $_.Trim() })
  if ($m -eq 'none' -and $c -match 'Set-Content|reg add') { continue }
  '{0,-5} {1,-62} {2,-9} {3,6} ms  {4}' -f $m, $c.Replace($bun, 'bun').Substring(0, [Math]::Min(62, $c.Replace($bun, 'bun').Length)), $r[0], $w.ElapsedMilliseconds, (($r | Where-Object { $_ -match ' pass$| fail$|^\(fail|denied|error|completed' } | Select-Object -First 9) -join ' / ')
} }
