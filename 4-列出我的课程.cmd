@echo off
chcp 65001 >nul
set CX_HOME=%~dp0
if "%CX_HOME:~-1%"=="\" set CX_HOME=%CX_HOME:~0,-1%
node "%CX_HOME%\src\courses.js"
echo.
echo 上面列出的是你账号下的课程。把要刷的那门的 courseid 和 clazzid 记下来。
pause
