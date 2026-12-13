# Yama guest: stop background self-updaters and maintenance churn (2026-12-13)
$ErrorActionPreference = 'SilentlyContinue'
$log = 'C:\Windows\Temp\quiet.log'
function Log($m) { "$(Get-Date -f s) $m" | Out-File -Append -Encoding utf8 $log }
function RegSet($k, $n, $v) { if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }; New-ItemProperty -Path $k -Name $n -Value $v -PropertyType DWord -Force | Out-Null }

# 1. scheduled tasks: OneDrive updater, Edge/Copilot updater, servicing + maintenance
$paths = '\Microsoft\Windows\Servicing\', '\Microsoft\Windows\TaskScheduler\', '\Microsoft\Windows\WindowsUpdate\',
         '\Microsoft\Windows\UpdateOrchestrator\', '\Microsoft\Windows\InstallService\', '\Microsoft\Windows\WaaSMedic\',
         '\Microsoft\Windows\Application Experience\', '\Microsoft\Windows\Customer Experience Improvement Program\',
         '\Microsoft\Windows\Defrag\', '\Microsoft\Windows\DiskCleanup\'
foreach ($t in Get-ScheduledTask) {
  if ($t.TaskName -like 'OneDrive*' -or $t.TaskName -like 'MicrosoftEdgeUpdate*' -or $paths -contains $t.TaskPath) {
    if ($t.State -ne 'Disabled') { $t | Disable-ScheduledTask | Out-Null; Log "task disabled: $($t.TaskPath)$($t.TaskName)" }
  }
}

# 2. Edge updater (also installs the Copilot app) and Store auto-install
foreach ($s in 'edgeupdate', 'edgeupdatem', 'InstallService') {
  Stop-Service $s -Force; RegSet "HKLM:\SYSTEM\CurrentControlSet\Services\$s" Start 4; Log "service Start=4: $s"
}
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate' UpdateDefault 0
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate' AutoUpdateCheckPeriodMinutes 0
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore' AutoDownload 2
RegSet 'HKCU:\Software\Policies\Microsoft\Windows\WindowsCopilot' TurnOffWindowsCopilot 1
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsCopilot' TurnOffWindowsCopilot 1
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' DisableWindowsConsumerFeatures 1

# 3. automatic maintenance (starts TiWorker component cleanup)
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Schedule\Maintenance' MaintenanceDisabled 1

# 4. crash: keep the stop screen up (no auto reboot) so screenshots catch the stop code
RegSet 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl' AutoReboot 0
RegSet 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl' CrashDumpEnabled 3

# 5. report
Log ("copilot dir present: " + (Test-Path 'C:\Program Files (x86)\Microsoft\Copilot'))
Log ("onedrive version: " + (Get-Item "$env:LOCALAPPDATA\Microsoft\OneDrive\OneDrive.exe").VersionInfo.FileVersion)
Log ("bugcheck events: " + ((Get-WinEvent -FilterHashtable @{LogName='System'; Id=1001,41,6008} -MaxEvents 20 | ForEach-Object { "$($_.TimeCreated.ToString('s')) id=$($_.Id) $($_.ProviderName)" }) -join ' | '))
Log 'done'
