# Yama CAPE guest prep (CAPEv2 "Preparing the guest"). Runs elevated at first logon from C:\ProgramData\YamaPrep.
# Stage 1 (normal boot): network, protections off, apps, agent, lived-in data, then reboot into Safe Mode.
# Stage 2 (Safe Mode, RunOnce '*'): disable Defender services/drivers (Tamper Protection can't block this), reboot normal.
# Stage 3 (finish.ps1 at next logon): verify, remove build files, write DONE marker.
$ErrorActionPreference = 'Continue'
$P = 'C:\ProgramData\YamaPrep'; $I = "$P\installers"
function Log($m){ "$(Get-Date -f s) $m" | Out-File -Append -Encoding ascii "$P\stages.log" }
function RegSet($k,$n,$v,$t='DWord'){ if(-not(Test-Path $k)){New-Item -Path $k -Force|Out-Null}; New-ItemProperty -Path $k -Name $n -Value $v -PropertyType $t -Force|Out-Null }

Log 'stage1 start'
# --- static IP on the e1000e NIC
$nic = Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object -First 1
Set-NetIPInterface -InterfaceIndex $nic.ifIndex -Dhcp Disabled
Get-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
Get-NetRoute -InterfaceIndex $nic.ifIndex -DestinationPrefix 0.0.0.0/0 -ErrorAction SilentlyContinue | Remove-NetRoute -Confirm:$false
New-NetIPAddress -InterfaceIndex $nic.ifIndex -IPAddress @@GUEST_IP@@ -PrefixLength 24 -DefaultGateway @@GATEWAY@@ | Out-Null
Set-DnsClientServerAddress -InterfaceIndex $nic.ifIndex -ServerAddresses @@GATEWAY@@
Set-NetConnectionProfile -InterfaceIndex $nic.ifIndex -NetworkCategory Private -ErrorAction SilentlyContinue
Start-Sleep 5; Log "ip set on $($nic.Name)"

# --- power: never sleep / blank
powercfg /change standby-timeout-ac 0; powercfg /change monitor-timeout-ac 0; powercfg /change hibernate-timeout-ac 0; powercfg /hibernate off

# --- Defender: what works while Tamper Protection is on (services are disabled in Safe Mode)
Set-MpPreference -DisableRealtimeMonitoring $true -DisableBehaviorMonitoring $true -DisableIOAVProtection $true -DisableScriptScanning $true -MAPSReporting 0 -SubmitSamplesConsent 2 -ErrorAction SilentlyContinue
Add-MpPreference -ExclusionPath 'C:\' -ErrorAction SilentlyContinue
$wd='HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender'
RegSet $wd DisableAntiSpyware 1; RegSet $wd DisableAntiVirus 1
RegSet "$wd\Real-Time Protection" DisableRealtimeMonitoring 1; RegSet "$wd\Real-Time Protection" DisableBehaviorMonitoring 1
RegSet "$wd\Real-Time Protection" DisableOnAccessProtection 1; RegSet "$wd\Real-Time Protection" DisableScanOnRealtimeEnable 1
RegSet "$wd\Spynet" SpynetReporting 0; RegSet "$wd\Spynet" SubmitSamplesConsent 2
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender Security Center\Notifications' DisableNotifications 1
# --- SmartScreen / mark-of-the-web prompts
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System' EnableSmartScreen 0
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer' SmartScreenEnabled 'Off' 'String'
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' SmartScreenEnabled 0
RegSet 'HKCU:\Software\Microsoft\Windows\CurrentVersion\AppHost' EnableWebContentEvaluation 0
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Attachments' SaveZoneInformation 1
RegSet 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Attachments' SaveZoneInformation 1
# --- UAC
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' EnableLUA 0
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' ConsentPromptBehaviorAdmin 0
# --- Firewall
netsh advfirewall set allprofiles state off | Out-Null
# --- Windows Update
$wu='HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'
RegSet "$wu\AU" NoAutoUpdate 1; RegSet "$wu\AU" AUOptions 1; RegSet $wu DisableWindowsUpdateAccess 1
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' DODownloadMode 0
foreach($s in 'wuauserv','UsoSvc','DoSvc'){ Stop-Service $s -Force -ErrorAction SilentlyContinue; Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue }
foreach($s in 'wuauserv','UsoSvc','WaaSMedicSvc'){ RegSet "HKLM:\SYSTEM\CurrentControlSet\Services\$s" Start 4 }  # Set-Service alone doesn't stick for wuauserv
Get-ScheduledTask -TaskPath '\Microsoft\Windows\WindowsUpdate\*','\Microsoft\Windows\UpdateOrchestrator\*' -ErrorAction SilentlyContinue | Disable-ScheduledTask -ErrorAction SilentlyContinue | Out-Null
# --- automatic maintenance, defrag, telemetry and other background noise
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Schedule\Maintenance' MaintenanceDisabled 1
Disable-ScheduledTask -TaskPath '\Microsoft\Windows\Defrag\' -TaskName 'ScheduledDefrag' -ErrorAction SilentlyContinue | Out-Null
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection' AllowTelemetry 0
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' DisableWindowsConsumerFeatures 1
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Search' AllowCortana 0
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Search' DisableWebSearch 1
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Error Reporting' Disabled 1
RegSet 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\AppCompat' DisableInventory 1
foreach($s in 'DiagTrack','dmwappushservice','WSearch','SysMain','MapsBroker'){ Stop-Service $s -Force -ErrorAction SilentlyContinue; Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue }
Get-ScheduledTask -TaskPath '\Microsoft\Windows\Application Experience\*','\Microsoft\Windows\Customer Experience Improvement Program\*' -ErrorAction SilentlyContinue | Disable-ScheduledTask -ErrorAction SilentlyContinue | Out-Null
RegSet 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' HideFileExt 0
Log 'protections off'

# --- runtimes and apps
Start-Process "$I\vc_redist.x64.exe" '/install /quiet /norestart' -Wait
Start-Process "$I\vc_redist.x86.exe" '/install /quiet /norestart' -Wait
Start-Process (Get-ChildItem "$I\7z*-x64.exe" | Select-Object -First 1).FullName '/S' -Wait
Start-Process "$I\Firefox-Setup.exe" '/S' -Wait
$ar = Get-ChildItem "$I\AcroRdr*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if($ar){ Start-Process $ar.FullName '/sAll /rs /msi EULA_ACCEPT=YES' -Wait }
Log 'apps installed'
# 32-bit Python per CAPE docs, plus Pillow for screenshots
Start-Process (Get-ChildItem "$I\python-*.exe" | Select-Object -First 1).FullName '/quiet InstallAllUsers=1 PrependPath=1 Include_test=0 TargetDir=C:\Python312' -Wait
$py='C:\Python312\python.exe'; $pyw='C:\Python312\pythonw.exe'
& $py -m pip install --no-index --find-links $I pillow 2>&1 | Out-File -Append -Encoding ascii "$P\stages.log"
Log "python: $(& $py -c 'import struct,PIL;print(struct.calcsize(\"P\")*8,PIL.__version__)')"

# --- CAPE agent: agent.pyw at logon, highest privileges
Copy-Item "$P\agent.py" 'C:\ProgramData\agent.pyw' -Force
$ta = New-ScheduledTaskAction -Execute $pyw -Argument 'C:\ProgramData\agent.pyw'
$tt = New-ScheduledTaskTrigger -AtLogOn -User '@@USERNAME@@'
$ts = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
$tp = New-ScheduledTaskPrincipal -UserId '@@USERNAME@@' -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName 'Agent' -Action $ta -Trigger $tt -Settings $ts -Principal $tp -Force | Out-Null
Log 'agent task created'

# --- Firefox: no welcome/onboarding, no self-update, no default-browser nags
$fd = 'C:\Program Files\Mozilla Firefox\distribution'; New-Item -ItemType Directory -Force $fd | Out-Null
$fp = @{policies=@{OverrideFirstRunPage='';OverridePostUpdatePage='';DisableTelemetry=$true;DontCheckDefaultBrowser=$true;DisableAppUpdate=$true;DisableDefaultBrowserAgent=$true;UserMessaging=@{SkipOnboarding=$true;ExtensionRecommendations=$false;FeatureRecommendations=$false;MoreFromMozilla=$false;WhatsNew=$false}}}
Set-Content "$fd\policies.json" -Encoding Ascii -Value ($fp | ConvertTo-Json -Depth 4)

# --- screen resolution 1920x1080
Add-Type @'
using System; using System.Runtime.InteropServices;
public class Res {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)] public struct DM {
  [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string dmDeviceName;
  public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
  public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
  public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
  [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string dmFormName;
  public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency,
  dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight; }
 [DllImport("user32.dll")] public static extern int EnumDisplaySettings(string d,int m,ref DM dm);
 [DllImport("user32.dll")] public static extern int ChangeDisplaySettings(ref DM dm,int f);
 public static int Set(int w,int h){ DM dm=new DM(); dm.dmSize=(short)Marshal.SizeOf(dm); EnumDisplaySettings(null,-1,ref dm);
  dm.dmPelsWidth=w; dm.dmPelsHeight=h; dm.dmFields=0x180000; return ChangeDisplaySettings(ref dm,1); } }
'@
Log "resolution 1920x1080 rc=$([Res]::Set(1920,1080))"

# --- lived-in user profile
& "$P\livedin.ps1"
Log 'lived-in done'

# --- stage 2 in Safe Mode
$s2 = @'
@echo off
for %%s in (WinDefend WdNisSvc WdNisDrv WdFilter WdBoot Sense SecurityHealthService wscsvc) do reg add "HKLM\SYSTEM\CurrentControlSet\Services\%%s" /v Start /t REG_DWORD /d 4 /f
bcdedit /deletevalue {current} safeboot
echo %date% %time% stage2 done >> C:\ProgramData\YamaPrep\stages.log
rem Task Scheduler is not running in Safe Mode, so the finish step goes through RunOnce
reg add HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce /v YamaFinish /t REG_SZ /d "powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\YamaPrep\finish.ps1" /f
shutdown /r /t 5
'@
Set-Content "$P\stage2.cmd" $s2 -Encoding Ascii
RegSet 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce' '*YamaStage2' "cmd /c $P\stage2.cmd" 'String'
bcdedit /set '{current}' safeboot minimal | Out-Null
Log 'stage1 done; rebooting to safe mode'
shutdown /r /t 10
