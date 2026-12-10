#!/usr/bin/env python3
"""
Bloat & health monitor for Jarrett's custom T3 Code setup.
Runs every 5 days via launchd (com.jarrett.t3code-bloat-monitor) or on demand.

Checks:
  - Custom T3 server RSS memory & uptime
  - statev2.sqlite (+ WAL/SHM) size
  - ~/.t3/userdata/logs/ total size (auto-trims custom-server.log if > 10 MB)
  - ~/.t3/caches/ and ~/.t3/worktrees/ size
  - Also refreshes ~/.t3/userdata/custom-subprojects.json for nested sidebar folders.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

HOME = Path.home()
T3_HOME = HOME / ".t3"
USERDATA = T3_HOME / "userdata"
STATE_DB = USERDATA / "statev2.sqlite"
LOGS_DIR = USERDATA / "logs"
CACHES_DIR = T3_HOME / "caches"
WORKTREES_DIR = T3_HOME / "worktrees"
CUSTOM_SERVER_LOG = LOGS_DIR / "custom-server.log"
SUBPROJECTS_CACHE = USERDATA / "custom-subprojects.json"

PLIST_LABEL = "com.jarrett.t3code-bloat-monitor"
PLIST_PATH = HOME / "Library" / "LaunchAgents" / f"{PLIST_LABEL}.plist"

# Alert thresholds (MB)
WARN_SERVER_RSS_MB = 450.0
WARN_DB_MB = 500.0
WARN_LOGS_MB = 150.0
WARN_CACHES_MB = 1024.0
MAX_CUSTOM_LOG_BYTES = 10 * 1024 * 1024


def dir_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    res = subprocess.run(["du", "-sk", str(path)], capture_output=True, text=True, check=False)
    if res.returncode == 0 and res.stdout.strip():
        try:
            return int(res.stdout.strip().split()[0]) * 1024
        except ValueError:
            pass
    return 0


def file_size_bytes(path: Path) -> int:
    try:
        return path.stat().st_size if path.exists() else 0
    except OSError:
        return 0


def mb(num_bytes: int) -> float:
    return num_bytes / (1024 * 1024)


def get_custom_server_rss_mb() -> tuple[int | None, float]:
    res = subprocess.run(
        ["ps", "-eo", "pid,rss,command"],
        capture_output=True,
        text=True,
        check=False,
    )
    for line in res.stdout.splitlines():
        if ".t3/custom-server/dist/bin.mjs" in line and "grep" not in line:
            parts = line.strip().split(None, 2)
            if len(parts) >= 2:
                try:
                    return int(parts[0]), int(parts[1]) / 1024.0
                except ValueError:
                    pass
    return None, 0.0


def trim_custom_server_log() -> bool:
    if not CUSTOM_SERVER_LOG.exists():
        return False
    size = file_size_bytes(CUSTOM_SERVER_LOG)
    if size <= MAX_CUSTOM_LOG_BYTES:
        return False
    try:
        data = CUSTOM_SERVER_LOG.read_bytes()
        # Keep the last 1 MB
        CUSTOM_SERVER_LOG.write_bytes(data[-1024 * 1024 :])
        return True
    except OSError:
        return False


def refresh_subprojects_cache() -> dict[str, list[str]]:
    by_root: dict[str, list[str]] = {}
    if not STATE_DB.exists():
        return by_root
    try:
        conn = sqlite3.connect(str(STATE_DB), timeout=5.0)
        roots = [
            row[0]
            for row in conn.execute(
                "SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL"
            ).fetchall()
        ]
        conn.close()
    except Exception:
        return by_root

    for root in roots:
        # Skip tool config dirs (~/.claude) and Obsidian Vault (notes, not sub-projects)
        root_name = Path(root).name
        if root_name.startswith(".") or root_name == "Obsidian Vault":
            continue
        sub_dir = Path(root) / "projects"
        try:
            if sub_dir.is_dir():
                with os.scandir(sub_dir) as it:
                    names = sorted(
                        entry.name
                        for entry in it
                        if entry.is_dir(follow_symlinks=False) and not entry.name.startswith(".")
                    )
                if names:
                    by_root[root] = names
        except OSError:
            continue

    try:
        SUBPROJECTS_CACHE.write_text(json.dumps({"byWorkspaceRoot": by_root}, indent=2))
    except OSError:
        pass
    return by_root


def send_macos_notification(title: str, subtitle: str, body: str) -> None:
    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace('"', '\\"')

    script = f'display notification "{esc(body)}" with title "{esc(title)}" subtitle "{esc(subtitle)}"'
    subprocess.run(["osascript", "-e", script], check=False)


def install_agent(interval_days: int) -> int:
    python_bin = sys.executable
    script_path = Path(__file__).resolve()
    log_path = LOGS_DIR / "bloat-monitor.log"
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    interval_seconds = max(1, interval_days) * 86400

    plist = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{python_bin}</string>
    <string>{script_path}</string>
    <string>--notify</string>
  </array>
  <key>StartInterval</key>
  <integer>{interval_seconds}</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>{log_path}</string>
  <key>StandardErrorPath</key>
  <string>{log_path}</string>
</dict>
</plist>
"""
    PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    PLIST_PATH.write_text(plist)
    uid = os.getuid()
    subprocess.run(["launchctl", "bootout", f"gui/{uid}", str(PLIST_PATH)], capture_output=True)
    res = subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(PLIST_PATH)], capture_output=True, text=True)
    if res.returncode != 0:
        print(f"ERROR loading LaunchAgent: {res.stderr.strip()}", file=sys.stderr)
        return 1
    print(f"Installed & loaded LaunchAgent: {PLIST_PATH} (every {interval_days} days)")
    return 0


def uninstall_agent() -> int:
    uid = os.getuid()
    if PLIST_PATH.exists():
        subprocess.run(["launchctl", "bootout", f"gui/{uid}", str(PLIST_PATH)], capture_output=True)
        PLIST_PATH.unlink()
        print(f"Removed LaunchAgent: {PLIST_PATH}")
    else:
        print("LaunchAgent not installed.")
    return 0


def run_check(notify: bool) -> int:
    trimmed = trim_custom_server_log()
    subprojects = refresh_subprojects_cache()

    pid, rss_mb = get_custom_server_rss_mb()
    db_bytes = (
        file_size_bytes(STATE_DB)
        + file_size_bytes(USERDATA / "statev2.sqlite-wal")
        + file_size_bytes(USERDATA / "statev2.sqlite-shm")
    )
    logs_bytes = dir_size_bytes(LOGS_DIR)
    caches_bytes = dir_size_bytes(CACHES_DIR)
    worktrees_bytes = dir_size_bytes(WORKTREES_DIR)

    warnings: list[str] = []
    if pid is not None and rss_mb > WARN_SERVER_RSS_MB:
        warnings.append(f"Server RAM high ({rss_mb:.0f} MB > {WARN_SERVER_RSS_MB:.0f} MB)")
    if mb(db_bytes) > WARN_DB_MB:
        warnings.append(f"statev2.sqlite high ({mb(db_bytes):.0f} MB > {WARN_DB_MB:.0f} MB)")
    if mb(logs_bytes) > WARN_LOGS_MB:
        warnings.append(f"Logs dir high ({mb(logs_bytes):.0f} MB > {WARN_LOGS_MB:.0f} MB)")
    if mb(caches_bytes) > WARN_CACHES_MB:
        warnings.append(f"Caches dir high ({mb(caches_bytes):.0f} MB > {WARN_CACHES_MB:.0f} MB)")

    print("=== T3 Code Custom Bloat Monitor ===")
    if pid is not None:
        print(f"  Server PID {pid}:    {rss_mb:.1f} MB RSS")
    else:
        print("  Server:            not running")
    print(f"  statev2.sqlite:    {mb(db_bytes):.1f} MB")
    print(f"  userdata/logs:     {mb(logs_bytes):.1f} MB" + (" (trimmed custom-server.log)" if trimmed else ""))
    print(f"  caches:            {mb(caches_bytes):.1f} MB")
    print(f"  worktrees:         {mb(worktrees_bytes):.1f} MB")
    print(f"  subproject roots:  {len(subprojects)} cached")

    if warnings:
        print("\nWARNINGS:")
        for w in warnings:
            print(f"  ! {w}")
        if notify:
            send_macos_notification(
                title="T3 Code Bloat Alert",
                subtitle=f"{len(warnings)} threshold(s) exceeded",
                body="; ".join(warnings),
            )
    else:
        print("\nStatus: Healthy (all metrics under threshold).")

    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Monitor T3 Code Custom for RAM/disk bloat.")
    parser.add_argument("--notify", action="store_true", help="Send macOS notification if bloat thresholds are exceeded.")
    parser.add_argument("--install-agent", action="store_true", help="Install 5-day launchd monitor.")
    parser.add_argument("--interval-days", type=int, default=5, help="Interval in days for --install-agent (default: 5).")
    parser.add_argument("--uninstall-agent", action="store_true", help="Remove the launchd monitor.")
    args = parser.parse_args()

    if args.install_agent:
        return install_agent(args.interval_days)
    if args.uninstall_agent:
        return uninstall_agent()
    return run_check(notify=args.notify)


if __name__ == "__main__":
    raise SystemExit(main())
