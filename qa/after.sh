#!/bin/bash
# The packaged Mac app: every way to quit with a healthy key, then over the identity key that Métis 2.21 left in the
# login keychain. Answers every question of macOS, however many there are, and quits while a question is open.
# usage: after.sh <app> <out folder> [questions: only the questions over the bar and the page]
set -u
APP=$1; OUT=$2; PART=${3:-all}; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd); PW=geheim
EXE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Contents/Info.plist"); swiftc -O "$HERE/win.swift" -o "$OUT/win" || exit 1
SUP="$HOME/Library/Application Support/asktoto"; SALT="$SUP/identity/owner-key-salt.v1"
say() { echo "[$(date -u +%H:%M:%S)] $*"; }
# A login keychain whose password is known here.
KC="$HOME/Library/Keychains/qa.keychain-db"; security create-keychain -p "$PW" "$KC"; security set-keychain-settings "$KC"; security unlock-keychain -p "$PW" "$KC"
security list-keychains -d user -s "$KC"; security default-keychain -d user -s "$KC"; security login-keychain -d user -s "$KC" 2>/dev/null
alive() { kill -0 "$PID" 2>/dev/null && echo alive || echo GONE; }
asked() { osascript -e 'tell application "System Events" to count windows of process "SecurityAgent"' 2>/dev/null || echo 0; }
salt() { [ -n "${LOCKED:-}" ] && { echo 'not looked at, the keychain is locked'; return; }; [ -f "$SALT" ] && python3 -I "$HERE/salt.py" "$SALT" "$SUP" || echo 'no file'; }
logged() { grep -h -r -o -E '\[owner-key\] [a-z ]*: [a-z]+' "$SUP/logs" "$HOME/Library/Logs/asktoto" "$HOME/Library/Logs/Métis" 2>/dev/null | sed 's/.*: //' | tr '\n' ' '; }
begin() { NAME=$1; local a=$2; shift 2; "$a/Contents/MacOS/$EXE" "$@" > "$OUT/$NAME.log" 2>&1 & PID=$!; say "== $NAME: started over a key that is: $(salt)"; }
own() { # text, or the button to press, of Métis's own question
  osascript <<AS 2>/dev/null
with timeout of 6 seconds
  tell application "System Events" to tell (first process whose unix id is $PID)
    repeat with w in windows
      if (name of every button of w) contains "Continue" then
        if "$1" is "text" then return (value of every static text of w) as text
        click button "$1" of w
        return "pressed $1"
      end if
      repeat with s in sheets of w
        if (name of every button of s) contains "Continue" then
          if "$1" is "text" then return "(sheet) " & ((value of every static text of s) as text)
          click button "$1" of s
          return "pressed $1 on a sheet"
        end if
      end repeat
    end repeat
  end tell
end timeout
return ""
AS
}
wait_own() { local i t; for i in $(seq 1 "$1"); do t=$(own text); [ -n "$t" ] && { say "   Métis asks after about $i s: $t"; "$OUT/win" "$PID" | sed 's/^/      window /'; screencapture -x "$OUT/$NAME-metis-asks.png"; return 0; }; sleep 1; done; say "   Métis asked nothing in $1 s"; return 1; }
quiet() { # seconds in which macOS must ask nothing
  local n=0 i; for i in $(seq 1 "$1"); do [ "$(asked)" != 0 ] && { n=$((n+1)); [ $n = 1 ] && screencapture -x "$OUT/$NAME-macos-asks.png"; }; sleep 1; done
  say "   questions of macOS seen in $1 s: $n, app: $(alive)"; }
wait_macos() { local i; for i in $(seq 1 25); do [ "$(asked)" != 0 ] && { sleep 1; say "   macOS asks: $(osascript -e 'tell application "System Events" to tell process "SecurityAgent" to return (value of every static text of window 1) as text' 2>&1 | cut -c1-260)"; screencapture -x "$OUT/$NAME-macos-asks.png"; return 0; }; sleep 1; done; say "   macOS asked nothing in 25 s"; return 1; }
macos() { # Deny, or the password and Allow
  if [ "$1" = Deny ]; then osascript -e 'tell application "System Events" to tell process "SecurityAgent" to click button "Deny" of window 1' 2>&1 | cut -c1-120
  else osascript <<AS 2>&1 | cut -c1-200
tell application "System Events" to tell process "SecurityAgent"
  set frontmost to true
  try
    set value of text field 1 of window 1 to "$PW"
  on error
    keystroke "$PW"
  end try
  delay 0.5
  click button "Allow" of window 1
end tell
AS
  fi; sleep 4; say "   after $1: questions left $(asked), app: $(alive), log says: $(logged)| key now: $(salt)"; }
finish() { kill -TERM "$PID" 2>/dev/null; local i=0; while kill -0 "$PID" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done
  if kill -0 "$PID" 2>/dev/null; then say "   STILL RUNNING 10 s after the request to quit"; kill -KILL "$PID"; fi; wait "$PID"; say "   ended with $? after $((i*100)) ms | key: $(salt)"; }

all_macos() { # the password and Allow for every question of macOS, one after the other
  local n=0 i t; while [ $n -lt 6 ]; do
    for i in $(seq 1 $([ $n = 0 ] && echo 25 || echo 6)); do [ "$(asked)" != 0 ] && break; sleep 1; done
    [ "$(asked)" = 0 ] && break
    n=$((n+1)); sleep 1; t=$(osascript -e 'tell application "System Events" to tell process "SecurityAgent" to return (value of every static text of window 1) as text' 2>&1 | cut -c1-230)
    say "   macOS asks, question $n: $t"; screencapture -x "$OUT/$NAME-macos-$n.png"
    osascript <<AS 2>&1 | cut -c1-120
tell application "System Events" to tell process "SecurityAgent"
  set frontmost to true
  try
    set value of text field 1 of window 1 to "$PW"
  on error
    keystroke "$PW"
  end try
  delay 0.5
  click button "Allow" of window 1
end tell
AS
    sleep 2
  done
  sleep 3; say "   questions of macOS answered: $n, left: $(asked), app: $(alive), log says: $(logged)| key now: $(salt)"; }
clear_macos() { sudo pkill -x SecurityAgent 2>/dev/null; sleep 1; }
earlier() { cp "$OUT/earlier.salt" "$SALT"; clear_macos; }
ends() { local i; for i in $(seq 1 "$1"); do kill -0 "$PID" 2>/dev/null || { wait "$PID"; say "   $2: ended by itself with $? after $((i*100)) ms"; return 0; }; sleep 0.1; done; say "   $2: STILL RUNNING after $(($1/10)) s"; return 1; }
request() { case $1 in
  signal) kill -TERM "$PID" ;;
  macos-asks) osascript -e "with timeout of 3 seconds" -e "tell application \"$NEW\" to quit" -e "end timeout" 2>&1 | head -2 ;;
  cmd-q) osascript -e "tell application \"System Events\"" -e "set frontmost of (first process whose unix id is $PID) to true" -e "delay 0.5" -e "keystroke \"q\" using command down" -e "end tell" 2>&1 | head -2 ;; esac; }

[ "$PART" = questions ] || { say "== every way to quit, the key is healthy"; bash "$HERE/quit.sh" "$APP" "$OUT/quit"; }
NEW=/Applications/Metis-next.app; sudo cp -R "$APP" "$NEW"; sudo chown -R "$(id -u)" "$NEW"
/usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString 9.9.9' "$NEW/Contents/Info.plist"; codesign --force --sign - --preserve-metadata=entitlements,flags,runtime "$NEW" 2>&1 | tail -1

cd "$HERE/earlier" && npm install --no-audit --no-fund --no-save electron@43.10.1 >/dev/null 2>&1; node node_modules/electron/install.js 2>/dev/null
export SALT_B64=$(openssl rand -base64 32) SALT_FILE="$SALT" SEAL_DIR="$RUNNER_TEMP/earlier"; mkdir -p "$SEAL_DIR"
mkdir -p "$(dirname "$SALT")" # the app makes it, and in the short mode it has not run yet
node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . > "$OUT/earlier.log" 2>&1 & E=$!; for i in $(seq 1 80); do kill -0 "$E" 2>/dev/null || break; sleep 0.5; done; kill -KILL "$E" 2>/dev/null
grep sealed "$OUT/earlier.log" || { say "the program that seals like 2.21 did not end:"; head -5 "$OUT/earlier.log"; }; cd - >/dev/null
say "the key 2.21 leaves: $(echo "$SALT_B64" | base64 -d | shasum -a 256 | cut -c1-10), file: $(salt)"
cp "$SALT" "$OUT/earlier.salt"

if [ "$PART" = all ]; then
begin password "$NEW"; wait_own 40; say "   $(own Continue)" & sleep 2; all_macos; finish; cp "$SALT" "$OUT/healthy.salt"
clear_macos; begin the-next-start "$NEW"; quiet 25; wait_own 2; finish
for how in signal macos-asks cmd-q; do
  earlier; begin "quit-by-$how-over-our-question" "$NEW"; wait_own 40; request $how
  ends 60 "asked to quit" || { say "   $(own Later)"; ends 60 "after Later" || { kill -KILL "$PID"; wait "$PID"; }; }
done
earlier; begin quit-over-the-question-of-macos "$NEW"; wait_own 40; say "   $(own Continue)" & sleep 2
wait_macos && { kill -TERM "$PID"; ends 60 "asked to quit" || { osascript -e 'tell application "System Events" to tell process "SecurityAgent" to click button "Deny" of window 1' >/dev/null 2>&1; ends 60 "after Deny" || { sample "$PID" 1 -file "$OUT/quit-over-macos-sample.txt" >/dev/null 2>&1; kill -KILL "$PID"; wait "$PID"; }; }; }
for n in 1 2 3; do
  earlier; open -a Finder; osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1; sleep 1
  open -g -a "$NEW"; sleep 9; PID=$(pgrep -x "$EXE" | head -1); NAME="in-the-background-$n"; say "== $NAME: app $PID, in front: $(osascript -e 'tell application "System Events" to name of first process whose frontmost is true')"
  "$OUT/win" "$PID" | sed 's/^/      window /'; say "   $(own Later)"; sleep 1; kill -TERM "$PID"; sleep 2; pkill -KILL -x "$EXE"; sleep 1
done
fi
say "crash reports: $(ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -c -i "^$EXE"), dumps: $(find "$SUP" -name '*.dmp' 2>/dev/null | wc -l | tr -d ' ')"

say "== questions over the bar: a company file lets this machine in without a sign-in and allows the test's connection"
D="/Library/Application Support/Métis"; sudo mkdir -p "$D"; echo '{"allowNoSso":true,"allowDebugSwitches":true}' | sudo tee "$D/managed-config.json" >/dev/null; sudo chown -R root:wheel "$D"; sudo chmod 755 "$D"; sudo chmod 644 "$D/managed-config.json"
clear_macos; mkdir -p "$SUP"; echo '{"onboardingDone":true,"contentProtection":false}' > "$SUP/settings.json"; mv "$SALT" "$OUT/opened.salt"
begin questions "$NEW" --remote-debugging-port=9555; WIN="$OUT/win" OUT="$OUT" APP_PID=$PID perl -e 'alarm shift; exec @ARGV' 420 node "$HERE/questions.mjs" 9555 || say "   the questions ended with $?"; head -c 1500 "$OUT/questions.log"; finish
earlier; begin over-the-bar "$NEW"; wait_own 40; screencapture -x "$OUT/over-the-bar.png"; say "   $(own Later)"; sleep 2; finish
if [ "$PART" = all ]; then # last, because a locked keychain can hold up everything that asks it
  cp "$OUT/healthy.salt" "$SALT"; clear_macos; security lock-keychain "$KC"; LOCKED=1; begin locked-keychain "$NEW"; quiet 30; wait_own 2
  screencapture -x "$OUT/locked-keychain.png"; say "   the app's own calls to the keychain still open: $(pgrep -x security | wc -l | tr -d ' ')"; finish; security unlock-keychain -p "$PW" "$KC"; LOCKED=
fi
true
