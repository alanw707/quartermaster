$ErrorActionPreference='Stop'
$folder=Join-Path $PSScriptRoot 'verify0430'
New-Item -ItemType Directory -Force $folder | Out-Null
Push-Location $folder
try {
  $release=gh release view v0.4.30 --json tagName,isDraft,isPrerelease,assets | ConvertFrom-Json
  if(!$release -or $release.isDraft -or $release.isPrerelease){throw 'No stable release'}
  gh release download v0.4.30 --skip-existing
  if($LASTEXITCODE){throw 'asset download failed'}
  $expected=@('qm.exe','Quartermaster_0.4.30_x64-portable.zip','Quartermaster_0.4.30_x64-setup.exe')
  foreach($f in $expected){
    $digest=(Get-FileHash $f -Algorithm SHA256).Hash
    if((Get-Content SHA256SUMS.txt) -notcontains "$digest  $f"){throw "mismatch $f"}
    "verified $f $digest"
  }
  Expand-Archive $expected[1] -DestinationPath portable -Force
  foreach($p in 'quartermaster','quartermaster-win32-x64'){
    $name="@alanw707/$p"
    $version=npm view $name version --prefer-online
    if($version -ne '0.4.30'){throw "latest $p is $version"}
    $pack=npm pack "$name@0.4.30" --prefer-online --ignore-scripts --json | ConvertFrom-Json
    if($LASTEXITCODE -or !$pack){throw 'npm download failed'}
    New-Item -ItemType Directory -Force $p | Out-Null
    tar -xf $pack.filename -C $p
    if($LASTEXITCODE){throw 'npm extraction failed'}
    $meta=Get-Content "$p/package/package.json" -Raw | ConvertFrom-Json
    if($meta.name -ne $name -or $meta.version -ne '0.4.30'){throw 'wrong package'}
    if($p -eq 'quartermaster'){
      if($meta.optionalDependencies.'@alanw707/quartermaster-win32-x64' -ne '0.4.30'){throw 'wrong optional dependency'}
      foreach($bin in 'bin/qm.js','bin/quartermaster.js'){if(!(Test-Path "$p/package/$bin")){throw 'missing launcher'}}
    }else{
      foreach($bin in 'qm.exe','quartermaster.exe'){
        if((Get-FileHash "$p/package/$bin").Hash -ne (Get-FileHash "portable/$bin").Hash){throw "npm mismatch $bin"}
      }
    }
    "verified $name $version $($pack.integrity)"
  }
} finally {Pop-Location}

