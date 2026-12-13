$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json | ConvertFrom-Json).version
$zip = "Quartermaster_$($version)_x64-portable.zip"
$manifest = 'out/SHA256SUMS.txt'
if ((Get-FileHash $manifest).Hash -ne $env:MANIFEST_SHA256) { throw 'Unexpected artifact manifest' }
$hashes = @{}
foreach ($line in Get-Content $manifest) {
  if ($line -notmatch '^([a-f0-9]{64})  ([^\\/]+)$') { throw 'Malformed artifact manifest' }
  $hashes[$Matches[2]] = $Matches[1]
}
$files = @(Get-ChildItem out -File | Where-Object Name -ne 'SHA256SUMS.txt')
if ($files.Count -ne 3 -or $hashes.Count -ne 3 -or !($files.Name -like '*-setup.exe')) { throw 'Incomplete desktop package' }
foreach ($file in $files) {
  if ((Get-FileHash $file.FullName).Hash -ne $hashes[$file.Name]) { throw "Checksum mismatch for $($file.Name)" }
}
Expand-Archive -LiteralPath "out/$zip" -DestinationPath portable
if ((Get-FileHash portable/qm.exe).Hash -ne $hashes['qm.exe']) { throw 'Portable CLI differs from standalone CLI' }
if (!(Test-Path portable/quartermaster.exe -PathType Leaf)) { throw 'Missing desktop host' }
