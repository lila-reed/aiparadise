#!/usr/bin/env bash
set -euo pipefail

# 沿用原有命令入口，和开发环境共用同一份依赖清单。
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/initialize_workspace.cjs"
