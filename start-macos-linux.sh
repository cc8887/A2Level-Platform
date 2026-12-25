#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${1:-8080}"
HOST="${HOST:-127.0.0.1}"

cd "$ROOT_DIR"

if command -v node >/dev/null 2>&1; then
  echo "[INFO] 使用 Node.js 启动 A2Level v0.1 本地服务（自动避让占用端口）..."
  exec node "$ROOT_DIR/server.js" --host "$HOST" --port "$PORT" --auto-port --open
elif command -v python3 >/dev/null 2>&1; then
  echo "[INFO] 未检测到 Node.js，切换 Python 3 零依赖 HTTP 服务: http://${HOST}:${PORT}"
  exec python3 -m http.server "$PORT" --bind "$HOST"
else
  echo "[ERROR] 未检测到 Node.js 或 Python 3，请先安装 Node.js (https://nodejs.org/)。" >&2
  exit 1
fi
