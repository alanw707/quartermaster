$ErrorActionPreference='Stop'
$log=Join-Path $PSScriptRoot 'update-local-0429.log'
function Note($s){ Add-Content -Path $log -Value "$(Get-Date -Format o) $s" }
try {
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $app=Get-Process -Id 31780
  $core=Get-Process -Id 45496
  $launcher=$env:QM_INSTALL_LAUNCHER
  $prefix=$env:QM_INSTALL_PREFIX
  $helper=Join-Path $launcher 'update.js'
  $homeDir=Join-Path $HOME '.quartermaster'
  if($app.ProcessName -ne 'quartermaster' -or $core.ProcessName -ne 'qm' -or $app.FileVersion -ne '0.4.28' -or $env:QM_APP_PID -ne '31780' -or !$app.Path.StartsWith($prefix+'\',[StringComparison]::OrdinalIgnoreCase) -or (Split-Path $app.Path) -ne (Split-Path $core.Path) -or !(Test-Path $helper)){throw 'Install changed'}
  $sessionDir=Join-Path $homeDir 'sessions'
  $marks=@(Get-ChildItem $sessionDir -Filter '*.running')
  if($marks.Count -ne 1 -or (Get-Content $marks[0].FullName -Raw | ConvertFrom-Json).pid -ne 45496){throw 'Unexpected session count'}
  $scope=[System.Windows.Automation.TreeScope]::Descendants
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
  $bySidebar=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'sidebar')
  $byLink=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Hyperlink)
  $deadline=(Get-Date).AddMinutes(3)
  $idle=0
  Note 'Waiting for the only running session to become idle.'
  while((Get-Date) -lt $deadline){
    if($app.HasExited -or $core.HasExited){throw 'App already closed'}
    $current=@(Get-ChildItem $sessionDir -Filter '*.running')
    if($current.Count -ne 1 -or $current[0].Name -ne $marks[0].Name){throw 'Session list changed; not restarting'}
    $sidebar=$root.FindFirst($scope,$bySidebar)
    if(!$sidebar){throw 'Cannot verify sidebar status'}
    $links=$sidebar.FindAll($scope,$byLink)
    $state=@($links|ForEach-Object {$_.Current.Name.Split(' ')[0]}|Where-Object {$_ -in 'running','waiting','idle'})
    if($state.Count -eq 1 -and $state[0] -eq 'idle'){$idle++}else{$idle=0}
    if($idle -ge 2){break}
    Start-Sleep -Seconds 2
  }
  if($idle -lt 2){throw 'Not idle; leaving desktop running'}
  if(@(Get-Process -Name qm,quartermaster).Count -ne 2){throw 'Other desktop processes present'}
  $node=$env:QM_INSTALL_NODE
  $argsList=@(('"'+$helper+'"'),'--version','0.4.29','--prefix',('"'+$prefix+'"'),'--launcher',('"'+$launcher+'"'),'--wait','31780,45496','--result',('"'+$homeDir+'\update.json"'),'--log',('"'+$homeDir+'\update.log"'))
  $update=Start-Process -FilePath $node -ArgumentList $argsList -WorkingDirectory $env:TEMP -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 400
  if($update.HasExited){throw 'Updater exited before close'}
  if(!$app.CloseMainWindow()){throw 'Desktop did not accept normal close'}
  Note 'Requested normal close; installed updater waiting for both processes.'
  if(!$update.WaitForExit(180000)){throw 'Updater still running'}
  Start-Sleep -Seconds 4
  $new=Get-Process -Name quartermaster -ErrorAction SilentlyContinue|Where-Object {$_.FileVersion -eq '0.4.29'}
  if(!$new){throw 'Reopen not verified; check update.log'}
  Note 'Verified desktop 0.4.29 reopened.'
} catch {Note $_.Exception.Message;exit 1}
