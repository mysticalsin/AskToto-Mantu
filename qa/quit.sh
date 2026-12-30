#!/bin/bash
# Starts the packaged Mac app, asks it to end in the ways macOS and a person use, and says whether the process ended.
# When it did not, the app is started again the way a person does it, and the windows are counted.
# usage: quit.sh <app> <out folder>
set -u
APP=$1; OUT=$2; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
EXE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Contents/Info.plist"); swiftc -O "$HERE/win.swift" -o "$OUT/win"
SUP="$HOME/Library/Application Support/asktoto"; LOG="$HOME/Library/Logs/asktoto/main.log"
say() { echo "[$(date -u +%H:%M:%S)] $*"; }
windows() { "$OUT/win" "$PID" | tr '\n' ';'; }
alive() { kill -0 "$PID" 2>/dev/null; }
helpers() { pgrep -P "$PID" 2>/dev/null | wc -l | tr -d ' '; }
ask() {
  case $1 in
    signal) kill -TERM "$PID" ;;
    macos-asks) osascript -e "tell application \"$APP\" to quit" 2>&1 | head -2 ;;
    cmd-q) osascript -e "tell application \"System Events\"" -e "set frontmost of (first process whose unix id is $PID) to true" -e "delay 1" -e "keystroke \"q\" using command down" -e "end tell" 2>&1 | head -2 ;;
  esac
}
for how in signal macos-asks cmd-q signal macos-asks cmd-q; do
  open -a "$APP"; PID=""; for i in $(seq 1 40); do PID=$(pgrep -x "$EXE" | head -1); [ -n "$PID" ] && [ -n "$(windows)" ] && break; sleep 0.5; done
  if [ -z "$PID" ]; then say "$how: the app did not start"; continue; fi
  sleep 6; before=$(windows); T0=$(python3 -c 'import time;print(time.time())')
  ask "$how"
  for i in $(seq 1 120); do alive || break; sleep 0.1; done
  if alive; then
    say "$how: STILL RUNNING after 12 s | windows before: $before after: $(windows) | child programs: $(helpers)"
    open -a "$APP"; sleep 8; say "   started again: windows: $(windows)"
    screencapture -x "$OUT/$how-again-$(date +%s).png"
    kill -KILL "$PID"; sleep 1
  else
    say "$how: ended after $(python3 -c "import time;print(round(time.time()-$T0,1))") s | windows before: $before"
  fi
  sleep 2
done
say "crash reports: $(ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -c -i "^$EXE"), dumps: $(find "$SUP" -name '*.dmp' 2>/dev/null | wc -l | tr -d ' ')"
grep -h -i -E "No handler registered|app.shutdown|uncaught|fatal" "$LOG" 2>/dev/null | sed -E 's/^\[[^]]*\] *//' | cut -c1-160 | sort | uniq -c | sort -rn | head -12
find "$SUP" -maxdepth 3 -name '*.jsonl' -path '*log*' 2>/dev/null | head -3 | while read -r f; do grep -h -o -E '"(app\.(start|shutdown)[a-z.]*)"' "$f" | sort | uniq -c; done
true
