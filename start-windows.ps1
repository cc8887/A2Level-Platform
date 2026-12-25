<#
.SYNOPSIS
  A2Level v0.1 Windows PowerShell 一键本地启动脚本
.EXAMPLE
  .\start-windows.ps1
  .\start-windows.ps1 -Port 8088 -NoBrowser
#>
param(
  [int]$Port = 8080,
  [string]$HostAddr = "127.0.0.1",
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  A2Level v0.1 · 实时流式造路马里奥 (Windows PowerShell)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $argsList = @("$RootDir\server.js", "--host", $HostAddr, "--port", "$Port", "--auto-port")
  if (-not $NoBrowser) {
    $argsList += "--open"
  }
  Write-Host "[INFO] 使用 Node.js ($($nodeCmd.Source)) 启动本地服务..." -ForegroundColor Green
  & node @argsList
  exit $LASTEXITCODE
}

$pyCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $pyCmd) { $pyCmd = Get-Command py -ErrorAction SilentlyContinue }

if ($pyCmd) {
  $url = "http://${HostAddr}:${Port}"
  Write-Host "[INFO] 未检测到 Node.js，切换 Python 零依赖 HTTP 服务兜底: $url" -ForegroundColor Yellow
  if (-not $NoBrowser) {
    Start-Process $url
  }
  if ($pyCmd.Name -eq "py.exe" -or $pyCmd.Name -eq "py") {
    & py -3 -m http.server $Port --bind $HostAddr
  } else {
    & python -m http.server $Port --bind $HostAddr
  }
  exit $LASTEXITCODE
}

Write-Host "[ERROR] 未检测到 Node.js 或 Python 3。" -ForegroundColor Red
Write-Host "请先安装 Node.js LTS (https://nodejs.org/) 或 Python 3 (https://www.python.org/) 后重试。" -ForegroundColor Yellow
exit 1
