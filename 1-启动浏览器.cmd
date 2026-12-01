@echo off
chcp 65001 >nul
title 学习通刷课 - 启动浏览器
set CX_HOME=%~dp0
if "%CX_HOME:~-1%"=="\" set CX_HOME=%CX_HOME:~0,-1%

echo 正在启动专用浏览器（Edge，调试端口 9333）…
echo 数据目录: %CX_HOME%\profile

start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" ^
  --remote-debugging-port=9333 ^
  --user-data-dir="%CX_HOME%\profile" ^
  --window-position=-2400,0 --window-size=1200,800 ^
  --no-first-run --no-default-browser-check ^
  --autoplay-policy=no-user-gesture-required ^
  --disable-features=CalculateNativeWinOcclusion ^
  --disable-backgrounding-occluded-windows ^
  --disable-renderer-backgrounding ^
  about:blank

timeout /t 6 >nul
echo 浏览器已启动。第一次使用请双击「显示窗口」把窗口搬到屏幕上扫码登录。
timeout /t 4 >nul