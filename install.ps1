# install.ps1 — 一键解压+自检（DSH 可直接调用）
param([string]$Zip = "")

$ErrorActionPreference = "Stop"
$target = "D:\cxwork"

if (-not (Test-Path "$target\src\queue.js")) {
  if (-not $Zip) {
    $cands = @(
      "$env:USERPROFILE\Downloads","$env:TEMP","$env:USERPROFILE\Desktop","D:\我的桌面"
    ) | Where-Object { Test-Path $_ }
    $found = Get-ChildItem -Path $cands -Filter "*.zip" -Recurse -ErrorAction SilentlyContinue |
             Where-Object { $_.Name -like "*学习通*" } | Select-Object -First 1
    if ($found) { $Zip = $found.FullName }
  }
  if (-not $Zip -or -not (Test-Path $Zip)) {
    Write-Output '{"ok":false,"reason":"找不到压缩包，请告诉 DSH 压缩包路径"}'
    exit 2
  }
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  Expand-Archive -LiteralPath $Zip -DestinationPath $target -Force
  Write-Output ("已解压到 " + $target)
}

$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) {
  Write-Output '{"ok":false,"reason":"没装 Node.js","action":"winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements"}'
  exit 3
}

& $node "$target\src\guide.js" --step=env
