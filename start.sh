#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENTRY="$ROOT_DIR/server/scripts/main.js"
if [[ ! -f "$ENTRY" ]]; then
    echo "Error: server/scripts/main.js was not found in the repository root." >&2
    exit 1
fi
for tool in node npm; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "Error: install Node.js 26 with npm and ensure both are on PATH." >&2
        exit 1
    fi
done

cd "$ROOT_DIR"
node "scripts/initialize_workspace.cjs"
PORT="${PORT:-$(node -p "require('./server/config/main.json').port")}"
if [[ "${1:-}" == "--foreground" ]]; then
    exec node "$ENTRY"
fi

mkdir -p "$ROOT_DIR/.bin"
LOG_FILE="$ROOT_DIR/.bin/server.log"
nohup node "$ENTRY" >"$LOG_FILE" 2>&1 </dev/null &
echo "AI Paradise started. Log: $LOG_FILE"
if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:$PORT" >/dev/null 2>&1 &
fi
