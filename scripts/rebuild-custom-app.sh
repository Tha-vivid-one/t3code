#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="T3 Code Custom.app"
DEST_APP="/Applications/${APP_NAME}"

echo "==> Building web + server bundles..."
cd "$REPO_DIR"
./node_modules/.bin/vp run --filter @t3tools/web --filter t3 build

echo "==> Building Tauri (WKWebView) app..."
cd "$REPO_DIR/apps/tauri-shell"
cargo tauri build --bundles app

SRC_APP="$REPO_DIR/apps/tauri-shell/src-tauri/target/release/bundle/macos/${APP_NAME}"
if [[ ! -d "$SRC_APP" ]]; then
  echo "ERROR: Built app not found at $SRC_APP" >&2
  exit 1
fi

echo "==> Stopping running T3 Code Custom (if any)..."
osascript -e 'tell application "T3 Code Custom" to quit' >/dev/null 2>&1 || true
sleep 1

echo "==> Installing to ${DEST_APP}..."
rm -rf "$DEST_APP"
cp -R "$SRC_APP" "$DEST_APP"

echo "==> Done! Launching ${APP_NAME}..."
open -a "$DEST_APP"
