@echo off
rem Yama guest first logon: copy the prep CD to disk, then run prep.ps1. %1 = prep CD drive (e.g. E:)
mkdir C:\ProgramData\YamaPrep 2>nul
xcopy /e /y /q %1\* C:\ProgramData\YamaPrep\ >nul
del /q C:\ProgramData\YamaPrep\autounattend.xml 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\YamaPrep\prep.ps1 > C:\ProgramData\YamaPrep\prep.log 2>&1
