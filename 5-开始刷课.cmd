@echo off
chcp 65001 >nul
set CX_HOME=%~dp0
if "%CX_HOME:~-1%"=="\" set CX_HOME=%CX_HOME:~0,-1%
echo ============================================
echo   多门课程请用英文逗号分隔，例如：
echo   音乐鉴赏,大学语文,高等数学A(2)
echo   程序会按你输入的顺序一门一门刷完
echo ============================================
set /p NAMES=请输入课程名: 
echo.
echo 即将开始：%NAMES%
node "%CX_HOME%\src\queue.js" --names=%NAMES%
pause
