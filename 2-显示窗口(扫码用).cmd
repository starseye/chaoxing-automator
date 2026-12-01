@echo off
chcp 65001 >nul
set CX_HOME=%~dp0
if "%CX_HOME:~-1%"=="\" set CX_HOME=%CX_HOME:~0,-1%
node "%CX_HOME%\src\window.mjs" show
timeout /t 3 >nul
