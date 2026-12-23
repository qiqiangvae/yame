#!/bin/sh
# Build Yame.app and install it into /Applications (or ~/Applications).
set -eu

cd "$(dirname "$0")/.."

if [ "$(uname -s)" != Darwin ]; then
  echo "这个脚本只支持 macOS。" >&2
  exit 1
fi

NAME=$(node -p "require('./src-tauri/tauri.conf.json').productName")
TARGET_DIR=${CARGO_TARGET_DIR:-$HOME/.cache/yame-cargo-target}
APP="$TARGET_DIR/release/bundle/macos/$NAME.app"

if [ ! -d node_modules ]; then
  npm install
fi

npm run tauri:build -- --bundles app

if [ ! -d "$APP" ]; then
  echo "构建产物不存在：$APP" >&2
  exit 1
fi

if [ -w /Applications ]; then
  DEST=/Applications
else
  DEST="$HOME/Applications"
  mkdir -p "$DEST"
fi

APP_PROCESS="$DEST/$NAME.app/Contents/MacOS/"
if pgrep -f "$APP_PROCESS" >/dev/null 2>&1; then
  osascript -e "tell application \"$NAME\" to quit" >/dev/null 2>&1 || true
  i=0
  while pgrep -f "$APP_PROCESS" >/dev/null 2>&1 && [ "$i" -lt 5 ]; do
    sleep 1
    i=$((i + 1))
  done
  pkill -f "$APP_PROCESS" >/dev/null 2>&1 || true
fi

rm -rf "$DEST/$NAME.app"
ditto "$APP" "$DEST/$NAME.app"
open "$DEST/$NAME.app"

echo "已安装并启动：$DEST/$NAME.app"