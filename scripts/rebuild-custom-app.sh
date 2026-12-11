#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="v1.app"
DEST_APP="/Applications/${APP_NAME}"
CUSTOM_SERVER_DIR="${HOME}/.t3/custom-server"
PLIST_PATH="${HOME}/Library/LaunchAgents/com.jarrett.t3code-custom-server.plist"
UID_NUM="$(id -u)"

echo "==> Building web + server bundles..."
cd "$REPO_DIR"
./node_modules/.bin/vp run --filter @t3tools/web --filter t3 build

echo "==> Deploying custom server to ${CUSTOM_SERVER_DIR}..."
launchctl bootout "gui/${UID_NUM}" "$PLIST_PATH" >/dev/null 2>&1 || true
rm -rf "$CUSTOM_SERVER_DIR"
npx --yes pnpm@12.26.0 --filter t3 --prod deploy "$CUSTOM_SERVER_DIR"
cp "$REPO_DIR/scripts/monitor-bloat.py" "$CUSTOM_SERVER_DIR/monitor-bloat.py"

echo "==> Refreshing sub-projects cache & restarting background server..."
python3 "$REPO_DIR/scripts/monitor-bloat.py" >/dev/null
rm -f "${HOME}/.t3/userdata/logs/custom-server.log"
if [[ -f "$PLIST_PATH" ]]; then
  launchctl bootstrap "gui/${UID_NUM}" "$PLIST_PATH"
fi

echo "==> Building Tauri (WKWebView) app..."
cd "$REPO_DIR/apps/tauri-shell"
cargo tauri build --bundles app

SRC_APP="$REPO_DIR/apps/tauri-shell/src-tauri/target/release/bundle/macos/${APP_NAME}"
if [[ ! -d "$SRC_APP" ]]; then
  echo "ERROR: Built app not found at $SRC_APP" >&2
  exit 1
fi

echo "==> Installing to ${DEST_APP}..."
osascript -e 'tell application "v1" to quit' >/dev/null 2>&1 || true
osascript -e 'tell application "T3 Code Custom" to quit' >/dev/null 2>&1 || true
sleep 1
rm -rf "$DEST_APP"
cp -R "$SRC_APP" "$DEST_APP"

echo "==> Done! Launching ${APP_NAME}..."
open -a "$DEST_APP"
