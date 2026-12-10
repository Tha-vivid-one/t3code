#!/usr/bin/env python3
"""
Upstream update watcher for Jarrett's t3code fork (Tha-vivid-one/t3code vs pingdotgg/t3code).

What it checks (read-only — never mutates your working tree or branches):
  1. Fetches upstream/main (blobless, fast).
  2. Counts commits behind/ahead of upstream/main and lists latest releases.
  3. Conflict radar: flags any files modified by BOTH upstream and your custom branch.
  4. Feature watchlist: flags upstream commits touching areas our fork customizes
     (Antigravity, session scanning, sidebar/projects, unread/settled, Tauri/desktop).
  5. Optional macOS notification (--notify) that deduplicates by upstream SHA,
     plus --install-agent / --uninstall-agent for automatic background checks.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

REPO_DIR = Path(__file__).resolve().parent.parent
STATE_FILE = Path.home() / ".t3" / "upstream-watch-state.json"
PLIST_LABEL = "com.jarrett.t3code-upstream-watch"
PLIST_PATH = Path.home() / "Library" / "LaunchAgents" / f"{PLIST_LABEL}.plist"

WATCH_KEYWORDS = [
    ("antigravity", "Antigravity integration"),
    ("agentsessionscanner", "Session scanner / importer"),
    ("agentsessionimporter", "Session importer"),
    ("boringsidebar", "Boring sidebar / project folders"),
    ("sub-project", "Sub-project grouping"),
    ("subproject", "Sub-project grouping"),
    ("unread", "Unread / attention badges"),
    ("settled", "Settled / active thread state"),
    ("tauri", "Tauri / native shell"),
]


def run(cmd: list[str], cwd: Path = REPO_DIR, check: bool = True) -> str:
    res = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True)
    if check and res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr.strip()}")
    return res.stdout.strip()


def send_macos_notification(title: str, subtitle: str, body: str) -> None:
    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace('"', '\\"')

    script = f'display notification "{esc(body)}" with title "{esc(title)}" subtitle "{esc(subtitle)}"'
    subprocess.run(["osascript", "-e", script], check=False)


def load_state() -> dict:
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text())
        except Exception:
            return {}
    return {}


def save_state(state: dict) -> None:
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(state, indent=2))


def install_agent(interval_seconds: int) -> int:
    python_bin = sys.executable
    script_path = Path(__file__).resolve()
    log_path = Path.home() / ".t3" / "userdata" / "logs" / "upstream-watch.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)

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
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>{log_path}</string>
  <key>StandardErrorPath</key>
  <string>{log_path}</string>
</dict>
</plist>
"""
    PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    PLIST_PATH.write_text(plist)
    subprocess.run(["launchctl", "unload", str(PLIST_PATH)], capture_output=True)
    res = subprocess.run(["launchctl", "load", str(PLIST_PATH)], capture_output=True, text=True)
    if res.returncode != 0:
        print(f"ERROR loading LaunchAgent: {res.stderr.strip()}", file=sys.stderr)
        return 1
    print(f"Installed & loaded LaunchAgent: {PLIST_PATH} (every {interval_seconds // 60} min)")
    return 0


def uninstall_agent() -> int:
    if PLIST_PATH.exists():
        subprocess.run(["launchctl", "unload", str(PLIST_PATH)], capture_output=True)
        PLIST_PATH.unlink()
        print(f"Removed LaunchAgent: {PLIST_PATH}")
    else:
        print("LaunchAgent not installed.")
    return 0


def check_upstream(notify: bool, no_fetch: bool, limit: int) -> int:
    if not no_fetch:
        run(["git", "fetch", "upstream", "main", "--no-tags"])

    branch = run(["git", "rev-parse", "--abbrev-ref", "HEAD"])
    head_sha = run(["git", "rev-parse", "HEAD"])
    upstream_sha = run(["git", "rev-parse", "upstream/main"])
    merge_base = run(["git", "merge-base", "HEAD", "upstream/main"])

    behind = int(run(["git", "rev-list", "--count", "HEAD..upstream/main"]))
    ahead = int(run(["git", "rev-list", "--count", "upstream/main..HEAD"]))

    # Files modified on our fork vs upstream since merge-base
    ours_files = set(filter(None, run(["git", "diff", "--name-only", f"{merge_base}..HEAD"]).splitlines()))
    theirs_files = set(filter(None, run(["git", "diff", "--name-only", f"{merge_base}..upstream/main"]).splitlines()))
    overlapping = sorted(ours_files & theirs_files)

    commits_raw = run(
        ["git", "log", f"HEAD..upstream/main", f"--max-count={limit}", "--format=%h\t%cs\t%s"]
    )
    commits = [line.split("\t", 2) for line in commits_raw.splitlines() if line.strip()]

    # Check watchlist hits across commit subjects and changed file paths
    watchlist_hits: list[tuple[str, str]] = []
    for sha, date_str, subject in commits:
        low = subject.lower()
        for kw, label in WATCH_KEYWORDS:
            if kw in low:
                watchlist_hits.append((label, f"{sha} ({date_str}): {subject}"))
                break
    for fpath in sorted(theirs_files):
        low = fpath.lower()
        for kw, label in WATCH_KEYWORDS:
            if kw in low:
                watchlist_hits.append((label, f"file: {fpath}"))
                break

    # Latest upstream release via gh (best-effort)
    latest_release = None
    gh_res = subprocess.run(
        ["gh", "release", "list", "--repo", "pingdotgg/t3code", "--limit", "1", "--json", "tagName,publishedAt,name"],
        cwd=str(REPO_DIR),
        capture_output=True,
        text=True,
    )
    if gh_res.returncode == 0 and gh_res.stdout.strip():
        try:
            rels = json.loads(gh_res.stdout)
            if rels:
                latest_release = rels[0]
        except Exception:
            pass

    print(f"=== T3 Code Upstream Watcher ({branch}) ===")
    print(f"  HEAD:          {head_sha[:10]} ({ahead} ahead of upstream/main)")
    print(f"  upstream/main: {upstream_sha[:10]} ({behind} new commits)")
    if latest_release:
        print(f"  Latest release: {latest_release.get('tagName')} ({latest_release.get('publishedAt')})")

    if behind == 0:
        print("\nStatus: Up to date with pingdotgg/t3code.")
    else:
        print(f"\nNew upstream commits (showing up to {limit} of {behind}):")
        for sha, date_str, subject in commits:
            print(f"  - {sha} {date_str}  {subject}")

        print("\nConflict Radar:")
        if overlapping:
            print(f"  WARNING — {len(overlapping)} overlapping file(s) touched by both upstream & your fork:")
            for f in overlapping:
                print(f"    ! {f}")
        else:
            print(f"  CLEAN — 0 overlapping files (your fork touches {len(ours_files)} file(s), upstream touched {len(theirs_files)}).")

        if watchlist_hits:
            print("\nWatchlist Highlights (areas relevant to your custom features):")
            seen_hits: set[str] = set()
            for label, detail in watchlist_hits[:15]:
                key = f"{label}:{detail}"
                if key not in seen_hits:
                    seen_hits.add(key)
                    print(f"  * [{label}] {detail}")

        print("\nTo pull upstream into your fork:")
        print(f"  cd {REPO_DIR} && git fetch upstream && git merge upstream/main")

    if notify and behind > 0:
        state = load_state()
        if state.get("last_notified_upstream_sha") != upstream_sha:
            conflict_note = f"{len(overlapping)} conflict(s)" if overlapping else "clean merge"
            watch_note = f", {len(watchlist_hits)} watchlist hit(s)" if watchlist_hits else ""
            send_macos_notification(
                title="T3 Code Upstream Update",
                subtitle=f"{behind} new commit(s) on pingdotgg/t3code",
                body=f"{conflict_note}{watch_note}. Run scripts/watch-upstream.py for details.",
            )
            state["last_notified_upstream_sha"] = upstream_sha
            save_state(state)

    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Watch pingdotgg/t3code for upstream updates relevant to your fork.")
    parser.add_argument("--notify", action="store_true", help="Send a macOS notification if new upstream commits exist.")
    parser.add_argument("--no-fetch", action="store_true", help="Skip git fetch upstream (use local refs).")
    parser.add_argument("--limit", type=int, default=20, help="Max upstream commits to display (default: 20).")
    parser.add_argument("--install-agent", action="store_true", help="Install macOS LaunchAgent to check automatically.")
    parser.add_argument("--interval-hours", type=int, default=4, help="Check interval in hours for --install-agent (default: 4).")
    parser.add_argument("--uninstall-agent", action="store_true", help="Remove the macOS LaunchAgent.")
    args = parser.parse_args()

    if args.install_agent:
        return install_agent(max(1, args.interval_hours) * 3600)
    if args.uninstall_agent:
        return uninstall_agent()
    return check_upstream(notify=args.notify, no_fetch=args.no_fetch, limit=args.limit)


if __name__ == "__main__":
    raise SystemExit(main())
