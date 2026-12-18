#!/bin/zsh
set -euo pipefail

OUT=${1:?output path}
QUERY=${2:?query string without leading ?}
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

"$CHROME" \
  --headless=new \
  --disable-gpu \
  --hide-scrollbars \
  --force-device-scale-factor=2 \
  --window-size=1440,856 \
  --default-background-color=08080F \
  --virtual-time-budget=8000 \
  --screenshot="$OUT" \
  "http://localhost:1420/?mock=1&${QUERY}" >/dev/null 2>&1

echo "$OUT"