@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
title A2Level v0.1 - 实时流式造路马里奥 (Windows 本地启动器)

cd /d "%~dp0"

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8080"

echo.
echo ============================================================
echo   A2Level v0.1 · 实时流式造路马里奥 (Windows 一键本地启动)
echo ============================================================
echo.

where node >nul 2>&1
if %errorlevel%==0 (
  echo [INFO] 检测到 Node.js，正在启动零依赖本地服务 ^(自动避让占用端口并打开浏览器^)...
  echo [INFO] 游玩过程中请保持本窗口开启，按 Ctrl+C 可退出服务。
  echo.
  node "%~dp0server.js" --port %PORT% --auto-port --open
  if not %errorlevel%==0 (
    echo.
    echo [ERROR] 本地服务异常退出 ^(Exit Code: %errorlevel%^)。
    pause
  )
  exit /b %errorlevel%
)

set "PY_CMD="
where py >nul 2>&1
if %errorlevel%==0 set "PY_CMD=py -3"
if "%PY_CMD%"=="" (
  where python >nul 2>&1
  if %errorlevel%==0 set "PY_CMD=python"
)

if not "%PY_CMD%"=="" (
  echo [INFO] 未检测到 Node.js，已自动切换 Python 零依赖 HTTP 服务兜底。
  echo [INFO] 访问地址: http://127.0.0.1:%PORT%
  echo [INFO] 游玩过程中请保持本窗口开启，按 Ctrl+C 可退出服务。
  echo.
  start "" "http://127.0.0.1:%PORT%"
  %PY_CMD% -m http.server %PORT% --bind 127.0.0.1
  if not %errorlevel%==0 (
    echo.
    echo [ERROR] Python HTTP 服务退出，如端口 %PORT% 被占用请尝试: start-windows.bat 8088
    pause
  )
  exit /b %errorlevel%
)

echo [ERROR] 当前 Windows 未检测到 Node.js 或 Python 3！
echo.
echo 请任选以下一种免费运行环境安装后，再次双击 start-windows.bat：
echo   1. 推荐安装 Node.js LTS ^(18+^): https://nodejs.org/
echo      ^(完整支持自动换端口、单元测试 npm test 与 SGLang CLI 压测脚本^)
echo   2. 或安装 Python 3: https://www.python.org/downloads/
echo.
pause
exit /b 1
