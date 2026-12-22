# Which part of starting a child fails under the write-restricted token, and what gets HTTPS working.
param([string]$Out)
$ErrorActionPreference = 'Stop'; Add-Type -Path "$PSScriptRoot\Sandbox.cs"
$dir = "D:\Git\qm-sandbox-run\spawn-$(Get-Date -Format HHmmss)"; $null = New-Item -ItemType Directory "$dir\project"; $sid = 'S-1-5-21-1190237461-2201983746-3310298471-4100'
$a = Get-Acl "$dir\project"; $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid), 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')); Set-Acl "$dir\project" $a
$envs = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase); foreach ($v in Get-ChildItem env:) { $envs[$v.Name] = $v.Value }; $envs['TEMP'] = $envs['TMP'] = "$dir\project"
Set-Content "$dir\project\t.js" 'const c = require("child_process"); for (const stdio of ["ignore", "inherit", "pipe", ["ignore","pipe","pipe"], ["inherit","pipe","inherit"]]) { const r = c.spawnSync("cmd", ["/c", "echo hi"], { stdio }); console.log(JSON.stringify(stdio), r.error ? r.error.code : "ok " + r.status, String(r.stdout ?? "").trim()); }'
$bun = (Get-Command bun).Source; $lines = @("package identity: $env:MSIX_PACKAGE_FAMILY_NAME")
$cmds = [ordered]@{ 'bun spawn' = "`"$bun`" t.js"; 'node spawn' = "node t.js"; 'https curl' = "curl.exe -sS -m 10 -o NUL -w %{http_code} https://example.com"; 'https bun' = "`"$bun`" -e `"fetch('https://example.com').then(r=>console.log(r.status))`""; 'https powershell' = "powershell -NoProfile -Command `"(Invoke-WebRequest -UseBasicParsing https://example.com).StatusCode`""; 'https git' = "git ls-remote https://github.com/oven-sh/bun HEAD"; 'pwsh pipeline' = "powershell -NoProfile -Command `"cmd /c echo x | Out-String`"" }
$null = icacls "$dir\project" /grant "$($env:USERNAME):(OI)(CI)F" /T /Q; $null = icacls "$dir\project" /setintegritylevel '(OI)(CI)L' /T /Q
foreach ($m in 'none','restricted','low') { foreach ($c in $cmds.GetEnumerator()) { $r = [Sandbox]::Run($m, $sid, [string[]]@(), $c.Value, "$dir\project", $envs, 40000); $lines += ('{0,-11} {1,-17} {2}' -f $m, $c.Key, (($r -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -First 7) -join ' | ')) } }
$lines; if ($Out) { $lines | Set-Content $Out -Encoding UTF8 }
