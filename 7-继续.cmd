@echo off
chcp 65001 >nul
set CX_HOME=%~dp0
if "%CX_HOME:~-1%"=="\" set CX_HOME=%CX_HOME:~0,-1%
del /q "%CX_HOME%\PAUSE" 2>nul
echo 已恢复。若刷课窗口已关，请重新双击「5-开始刷课」。
timeout /t 4 >nul
