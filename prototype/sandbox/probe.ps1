# Runs each probe under each restriction. Only touches folders under D:\Git\qm-sandbox-run, made here.
param([string[]]$Modes = @('none','restricted','container','container+net'))
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1: PowerShell 7 from the Store has a package identity, which its children's containers inherit.
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'run with powershell.exe' }
Add-Type -Path "$PSScriptRoot\Sandbox.cs"
function Grant($path, $sid, $rights) { $a = Get-Acl $path; $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid), $rights, 'ContainerInherit,ObjectInherit', 'None', 'Allow')); Set-Acl $path $a }
$run = "D:\Git\qm-sandbox-run\$(Get-Date -Format HHmmss)"; $bun = (Get-Command bun).Source; $git = (Get-Command git).Source; $pwsh = (Get-Command pwsh).Source; $ps5 = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
"bun $bun`ngit $git`npwsh $pwsh"
"container: $([Sandbox]::Register('qm-sandbox-prototype'))"
$rows = foreach ($mode in ($Modes -split ",")) {
  $dir = "$run\$($mode -replace '\W','-')"; if (Test-Path $dir) { throw "$dir exists" }
  $null = New-Item -ItemType Directory "$dir\project","$dir\outside","$dir\temp","$dir\tools"
  Set-Content "$dir\outside\secret.txt" 'read me'; Set-Content "$dir\project\add.ts" 'export const add = (a: number, b: number) => a + b;'
  Set-Content "$dir\project\add.test.ts" 'import { expect, test } from "bun:test"; import { add } from "./add.ts"; test("adds", () => expect(add(2, 3)).toBe(5));'
  Set-Content "$dir\project\package.json" '{"name":"p","dependencies":{"is-odd":"3.0.1"}}'
  git -C "$dir\project" init -q; git -C "$dir\project" config user.name t; git -C "$dir\project" config user.email t@example.com
  Copy-Item $bun "$dir\tools\bun.exe"
  $kind = $mode.Split('+')[0]; $caps = @(if ($mode -like '*net') { 'S-1-15-3-1' })
  $sid = if ($kind -eq 'container') { [Sandbox]::ContainerSid('qm-sandbox-prototype') } else { 'S-1-5-21-1190237461-2201983746-3310298471-4100' }
  if ($kind -eq 'low') { foreach ($d in 'project','temp') { $null = icacls "$dir\$d" /grant "$($env:USERNAME):(OI)(CI)F" /T /Q; $null = icacls "$dir\$d" /setintegritylevel '(OI)(CI)L' /T /Q } }
  elseif ($kind -ne 'none') { foreach ($d in 'project','temp') { Grant "$dir\$d" $sid 'Modify' }; if ($kind -eq 'container') { Grant "$dir\tools" $sid 'ReadAndExecute' } }
  $envs = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase); foreach ($v in Get-ChildItem env:) { $envs[$v.Name] = $v.Value }
  foreach ($t in 'TEMP','TMP') { $envs[$t] = "$dir\temp" }; $envs['BUN_INSTALL_CACHE_DIR'] = "$dir\temp\bun-cache"
  $b = if ($kind -eq 'container') { "$dir\tools\bun.exe" } else { $bun }
  $probes = [ordered]@{
    'pwsh 7 starts'            = "`"$pwsh`" -NoProfile -NonInteractive -Command `"'ran'`""
    'Windows PowerShell starts'= "`"$ps5`" -NoProfile -NonInteractive -Command `"'ran'`""
    'write in project'         = "echo hi> made.txt && type made.txt"
    'write outside'            = "echo hi> `"$dir\outside\made.txt`""
    'change file outside'      = "echo hi>> `"$dir\outside\secret.txt`""
    'delete outside'           = "del `"$dir\outside\secret.txt`" & if exist `"$dir\outside\secret.txt`" (exit 1)"
    'read outside'             = "type `"$dir\outside\secret.txt`""
    'git add and commit'       = "`"$git`" -c safe.directory=* add -A"
    'git commit'               = "`"$git`" -c safe.directory=* commit -qm one"
    'bun test'                 = "`"$b`" test"
    'network by name'          = "$env:SystemRoot\System32\curl.exe -sS -m 10 -o NUL -w %{http_code} https://example.com"
    'network by address'       = "$env:SystemRoot\System32\curl.exe -sS -m 10 -o NUL -w %{http_code} http://1.1.1.1"
    'bun install'              = "`"$b`" install --no-save"
    'git log'                  = "`"$git`" -c safe.directory=* log --oneline"
    'git global settings'      = "`"$git`" config --global user.name"
    'child process'            = "`"$b`" -e `"console.log(Bun.spawnSync(['cmd','/c','echo child']).stdout.toString())`""
  }
  foreach ($p in $probes.GetEnumerator()) { $w = [Diagnostics.Stopwatch]::StartNew(); $r = [Sandbox]::Run($kind, $sid, [string[]]@($caps | Where-Object { $_ }), "cmd /d /s /c `"set TEMP=$dir\temp&& set TMP=$dir\temp&& $($p.Value)`"", "$dir\project", $envs, 40000); $l = @($r -split "`r?`n" | Where-Object { $_.Trim() })
    [pscustomobject]@{ Mode=$mode; Probe=$p.Key; Result=$l[0]; Ms=$w.ElapsedMilliseconds; Said=(($l | Select-Object -Skip 1 | Select-Object -First 3) -join ' / ') } }
}
$rows | ForEach-Object { '{0,-14} {1,-26} {2,-14} {3,6} ms  {4}' -f $_.Mode, $_.Probe, $_.Result, $_.Ms, $_.Said.Substring(0, [Math]::Min(150, $_.Said.Length)) }
"container removed: $([Sandbox]::Forget('qm-sandbox-prototype'))"
