#!/bin/zsh
set -euo pipefail

OUT=${1:-/tmp/yame-window.png}
ROOT=$(cd "$(dirname "$0")/.." && pwd)

INFO=$(swift "$ROOT/scripts/window-info.swift" 2>/dev/null | head -n 1 || true)
if [[ -z "${INFO}" ]]; then
  echo "Yame window not found" >&2
  exit 1
fi

ID=${INFO%% *}
screencapture -x -o -l "${ID}" "${OUT}"
echo "${OUT}"