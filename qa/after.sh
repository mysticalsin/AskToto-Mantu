#!/bin/bash
# The packaged Mac app on a new profile, after an update, and over the identity key that Métis 2.21 left in the login
# keychain. Counts the questions of macOS and answers Métis's own one in every way.
# usage: after.sh <app> <out folder>
set -u
APP=$1; OUT=$2; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd); PW=geheim
EXE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Contents/Info.plist"); swiftc -O "$HERE/win.swift" -o "$OUT/win" || exit 1
SUP="$HOME/Library/Application Support/asktoto"; SALT="$SUP/identity/owner-key-salt.v1"
say() { echo "[$(date -u +%H:%M:%S)] $*"; }
# A login keychain whose password is known here.
KC="$HOME/Library/Keychains/qa.keychain-db"; security create-keychain -p "$PW" "$KC"; security set-keychain-settings "$KC"; security unlock-keychain -p "$PW" "$KC"
security list-keychains -d user -s "$KC"; security default-keychain -d user -s "$KC"; security login-keychain -d user -s "$KC" 2>/dev/null
alive() { kill -0 "$PID" 2>/dev/null && echo alive || echo GONE; }
asked() { osascript -e 'tell application "System Events" to count windows of process "SecurityAgent"' 2>/dev/null || echo 0; }
salt() { [ -f "$SALT" ] && python3 -I "$HERE/salt.py" "$SALT" "$SUP" || echo 'no file'; }
logged() { grep -h -r -o -E '\[owner-key\] [a-z ]*: [a-z]+' "$SUP/logs" "$HOME/Library/Logs/asktoto" "$HOME/Library/Logs/Métis" 2>/dev/null | sed 's/.*: //' | tr '\n' ' '; }
begin() { NAME=$1; "$2/Contents/MacOS/$EXE" > "$OUT/$NAME.log" 2>&1 & PID=$!; say "== $NAME: started over a key that is: $(salt)"; }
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

begin new-profile "$APP"; quiet 20; wait_own 2; finish
NEW=/Applications/Metis-next.app; sudo cp -R "$APP" "$NEW"; sudo chown -R "$(id -u)" "$NEW"
/usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString 9.9.9' "$NEW/Contents/Info.plist"; codesign --force --sign - --preserve-metadata=entitlements,flags,runtime "$NEW" 2>&1 | tail -1
begin after-an-update "$NEW"; quiet 30; wait_own 2; finish

cd "$HERE/earlier" && npm install --no-audit --no-fund --no-save electron@43.10.1 >/dev/null 2>&1; node node_modules/electron/install.js 2>/dev/null
export SALT_B64=$(openssl rand -base64 32) SALT_FILE="$SALT" SEAL_DIR="$RUNNER_TEMP/earlier"; mkdir -p "$SEAL_DIR"
node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . 2>&1 | grep sealed; cd - >/dev/null
say "the key 2.21 leaves: $(echo "$SALT_B64" | base64 -d | shasum -a 256 | cut -c1-10), file: $(salt), entry: $(security dump-keychain "$KC" 2>/dev/null | grep -o '"svce"<blob>=.*Safe Storage.*' | head -1)"
cp "$SALT" "$OUT/earlier.salt"; same() { cmp -s "$SALT" "$OUT/earlier.salt" && echo 'file untouched' || echo 'file changed'; }

begin later "$NEW"; wait_own 40; say "   $(own Later)"; quiet 15; say "   $(same), log says: $(logged)"; finish
begin deny "$NEW"; wait_own 40; say "   $(own Continue)" & sleep 2; wait_macos && macos Deny; say "   $(same)"; finish
begin password "$NEW"; wait_own 40; own Continue >/dev/null & sleep 2; wait_macos && macos password; quiet 10; finish
begin the-next-start "$NEW"; quiet 25; wait_own 2; finish
security lock-keychain "$KC"; begin locked-keychain "$NEW"; quiet 35; wait_own 2; finish; security unlock-keychain -p "$PW" "$KC"
begin unlocked-again "$NEW"; quiet 10; finish
# With the bar instead of the set-up window: is the question in front there too?
cp "$OUT/earlier.salt" "$SALT"; rm -f "$SUP"/settings.json; echo '{"onboardingDone":true}' > "$SUP/settings.json"
begin over-the-bar "$NEW"; wait_own 40; say "   $(own Later)"; sleep 3; screencapture -x "$OUT/over-the-bar-after.png"; finish
say "crash reports: $(ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -c -i "^$EXE"), dumps: $(find "$SUP" -name '*.dmp' 2>/dev/null | wc -l | tr -d ' ')"
true
