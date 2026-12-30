#!/bin/bash
# Starts the packaged Mac app on a hosted machine while the login keychain is in one state after the other,
# answers every question of macOS with Cancel or Deny, and says whether the app is still there.
# usage: start.sh <app> <out folder>
set -u
APP=$1; OUT=$2; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
SUP="$HOME/Library/Application Support/asktoto"; KC="$HOME/Library/Keychains/login.keychain-db"; ITEM="asktoto Safe Storage"
exe() { /usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$1/Contents/Info.plist"; }
EXE=$(exe "$APP"); swiftc -O "$HERE/win.swift" -o "$OUT/win"
say() { echo "[$(date -u +%H:%M:%S)] $*"; }
has_item() { security find-generic-password -s "$ITEM" "$KC" >/dev/null 2>&1 && echo yes || echo no; }
reports() { ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -c -i -E "^$EXE"; }
dumps() { find "$SUP" -name '*.dmp' 2>/dev/null | wc -l | tr -d ' '; }
alive() { kill -0 "$PID" 2>/dev/null && echo alive || echo GONE; }
asked() { "$OUT/win" | grep -c '^SecurityAgent'; }
own() { "$OUT/win" | grep "^$EXE" | cut -f2- | tr '\t' ' ' | tr '\n' ';'; }
# A third word switches the identity key's question to the system key store off (the variable that one place still reads).
begin() { NAME=$1; if [ -n "${3:-}" ]; then ASKTOTO_LOCAL_KEYSTORE=1 "$2/Contents/MacOS/$EXE" > "$OUT/$NAME.log" 2>&1 & else "$2/Contents/MacOS/$EXE" > "$OUT/$NAME.log" 2>&1 & fi; PID=$!; say "== $NAME: started, item before: $(has_item)"; }
cancel() {
  local r; r=$(osascript <<'AS' 2>&1
tell application "System Events" to tell process "SecurityAgent"
  set t to ""
  try
    set t to (value of every static text of window 1) as text
  end try
  set n to name of every button of window 1
  if n contains "Cancel" then
    click button "Cancel" of window 1
    return "Cancel | " & t
  else if n contains "Deny" then
    click button "Deny" of window 1
    return "Deny | " & t
  end if
  return "no such button | " & t
end tell
AS
); say "   pressed: $r"; sleep 2
  if [ "$PRESSED" = "$(asked)" ] && ! echo "$r" | grep -q -E '^(Cancel|Deny)'; then sudo pkill -x SecurityAgent && say "   the question was taken away"; sleep 2; fi
}
watch_questions() { # seconds to look for questions
  local end=$(( $(date +%s) + $1 )) n=0
  while [ "$(date +%s)" -lt "$end" ]; do
    PRESSED=$(asked)
    if [ "$PRESSED" != 0 ]; then
      n=$((n+1)); say "   macOS asks (question $n), app: $(alive), own windows: $(own)"
      [ $n -le 3 ] && screencapture -x "$OUT/$NAME-question-$n.png"
      if [ $n = 1 ]; then sleep 8; sample "$PID" 1 -file "$OUT/$NAME-sample.txt" >/dev/null 2>&1
        say "   the main thread meanwhile: $(grep -m1 -o -E 'SecItemCopyMatching|SecKeychain[A-Za-z]*|SecItemAdd' "$OUT/$NAME-sample.txt" || echo 'not in the keychain')"; fi
      cancel; [ $n -ge 12 ] && break
    fi
    sleep 1
  done
  say "   questions: $n, app: $(alive), own windows: $(own), item now: $(has_item), crash reports: $(reports), dumps: $(dumps)"
  screencapture -x "$OUT/$NAME-end.png"
}
finish() {
  kill -TERM "$PID" 2>/dev/null; local i=0; while kill -0 "$PID" 2>/dev/null && [ $i -lt 20 ]; do sleep 1; i=$((i+1)); done
  if kill -0 "$PID" 2>/dev/null; then say "   still there 20 s after the request to quit"; kill -KILL "$PID"; fi
  wait "$PID"; say "   ended with $? after ${i} s, crash reports: $(reports), dumps: $(dumps)"
}
fresh() {
  [ -d "$SUP" ] && mv "$SUP" "$OUT/profile-$(date +%s)"
  security delete-generic-password -s "$ITEM" "$KC" >/dev/null 2>&1
  security delete-generic-password -s com.mantu.asktoto.master-key "$KC" >/dev/null 2>&1; true
}
say "login keychain: $(security show-keychain-info "$KC" 2>&1 | tail -1)"
fresh; begin first "$APP"; watch_questions 25; finish
begin again "$APP"; watch_questions 20; finish
# What an update does to a build signed ad hoc: another version, another signature, the same profile.
NEW=/Applications/Metis-next.app; sudo cp -R "$APP" "$NEW"; sudo chown -R "$(id -u)" "$NEW"
/usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString 9.9.9' "$NEW/Contents/Info.plist"
codesign --force --sign - --preserve-metadata=entitlements,flags,runtime "$NEW" 2>&1 | tail -1
begin after-an-update "$NEW"; watch_questions 60; finish
begin after-an-update-again "$NEW"; watch_questions 30; finish
begin updated-without-that-call "$NEW" off; watch_questions 45; finish
for n in 1 2 3 4 5; do begin "quit-$n" "$APP"; watch_questions 8; finish; done
security lock-keychain "$KC"; begin locked-keychain "$APP"; watch_questions 60; finish
security lock-keychain "$KC"; begin locked-without-that-call "$APP" off; watch_questions 45; finish
cp "$HOME/Library/Logs/DiagnosticReports/"*"$EXE"* "$OUT/" 2>/dev/null
for f in "$SUP/logs/main.log" "$HOME/Library/Logs/asktoto/main.log" "$HOME/Library/Logs/Metis/main.log"; do [ -f "$f" ] && cp "$f" "$OUT/app-main.txt" && say "log $f"; done
grep -h -i -E "keystore|keychain|fatal|uncaught|owner|error" "$OUT/app-main.txt" 2>/dev/null | cut -c1-220 | sort | uniq -c | sort -rn | head -30
true
