@echo off
chcp 65001 >nul
set CX_HOME=%~dp0
if "%CX_HOME:~-1%"=="\" set CX_HOME=%CX_HOME:~0,-1%
echo. > "%CX_HOME%\PAUSE"
echo 已请求暂停：当前这一节播完就停手，进度已保存。
timeout /t 4 >nul
