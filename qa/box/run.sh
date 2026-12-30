#!/bin/bash
# Is a native question seen, does the app go on meanwhile, can it be closed by the app, and can the app quit?
# usage: run.sh <out folder>
set -u
OUT=$1; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
swiftc -O "$HERE/../win.swift" -o "$OUT/win" || exit 1
cd "$HERE" && npm install --no-audit --no-fund --no-save electron@43.10.1 >/dev/null 2>&1; node node_modules/electron/install.js 2>/dev/null
E=node_modules/electron/dist/Electron.app/Contents/MacOS/Electron; export BOX_LOG="$OUT/box.jsonl" BOX_PROFILE="$RUNNER_TEMP/box"
say() { echo "[$(date -u +%H:%M:%S)] $*"; }
look() { osascript <<AS 2>&1
with timeout of 6 seconds
  tell application "System Events" to tell (first process whose unix id is $PID)
    set r to ""
    repeat with w in windows
      set r to r & "[window " & (subrole of w as text) & ": " & (name of every button of w as text)
      try
        repeat with s in sheets of w
          set r to r & " sheet: " & (name of every button of s as text)
        end repeat
      end try
      set r to r & "]"
    end repeat
    return r
  end tell
end timeout
AS
}
press() { osascript <<AS 2>&1
with timeout of 6 seconds
  tell application "System Events" to tell (first process whose unix id is $PID)
    repeat with w in windows
      if (name of every button of w) contains "Later" then
        click button "Later" of w
        return "pressed on a window"
      end if
      repeat with s in sheets of w
        if (name of every button of s) contains "Later" then
          click button "Later" of s
          return "pressed on a sheet"
        end if
      end repeat
    end repeat
  end tell
end timeout
return "no button found"
AS
}
one() { # parent, how, focus the app first, hide the windows from pictures
  local name="$1-$2-focus$3-protect$4"
  if [ "$3" = 0 ]; then open -a Finder; sleep 0.5; osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1; fi
  : > "$BOX_LOG"; BOX_FOCUS=$3 BOX_PROTECT=$4 "$E" . "$1" "$2" > "$OUT/$name.log" 2>&1 & PID=$!
  local i; for i in $(seq 1 40); do grep -q opened "$BOX_LOG" && break; sleep 0.25; done; sleep 2.5
  say "== $name"; say "   on screen: $("$OUT/win" "$PID" | tr '\n' ';')"; say "   seen by System Events: $(look)"
  screencapture -x "$OUT/$name.png"
  case $2 in
    answer) say "   $(press)" ;;
    abort) sleep 6 ;;
    quit) kill -TERM "$PID"; sleep 3; if kill -0 "$PID" 2>/dev/null; then say "   STILL RUNNING 3 s after the request to quit"; say "   $(press)"; else say "   ended on the request to quit"; fi ;;
  esac
  for i in $(seq 1 40); do kill -0 "$PID" 2>/dev/null || break; sleep 0.1; done
  if kill -0 "$PID" 2>/dev/null; then say "   had to be killed"; kill -KILL "$PID"; fi; wait "$PID" 2>/dev/null
  sed 's/^/      /' "$BOX_LOG"
}
for p in none overlay overlay-through overlay-bar host-hidden host-1 host-260; do one $p answer 0 0; done
for p in none overlay overlay-bar host-hidden host-1 host-260; do one $p quit 0 0; done
for p in overlay host-hidden host-1 host-260; do one $p abort 0 0; done
for p in none overlay overlay-through overlay-bar host-260; do one $p answer 1 1; done
true
