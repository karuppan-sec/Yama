# Stage 3 (normal boot after Safe Mode): verify, clean up build traces, leave a DONE marker.
$P='C:\ProgramData\YamaPrep'
$d = Get-MpComputerStatus -ErrorAction SilentlyContinue
"$(Get-Date -f s) finish: WinDefend=$((Get-Service WinDefend -ErrorAction SilentlyContinue).Status) RTP=$($d.RealTimeProtectionEnabled) UAC=$((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).EnableLUA) Agent=$((Get-ScheduledTask Agent -ErrorAction SilentlyContinue).State)" | Out-File -Append -Encoding ascii "$P\stages.log"
Remove-Item "$P\installers" -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem $P -Exclude *.log | Remove-Item -Force -ErrorAction SilentlyContinue
Remove-Item C:\Windows\Panther\unattend.xml,C:\Windows\Panther\Unattend\unattend.xml -Force -ErrorAction SilentlyContinue
# Firefox registers itself to autostart after the first run in livedin.ps1
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -EA 0 | ForEach-Object { $_.PSObject.Properties } | Where-Object Name -like 'Mozilla-Firefox-*' | ForEach-Object { Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name $_.Name }
Clear-RecycleBin -Force -ErrorAction SilentlyContinue
"done" | Out-File "$P\DONE"
