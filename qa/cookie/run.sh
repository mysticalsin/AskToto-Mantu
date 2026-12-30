#!/bin/bash
# Does Chromium's encrypted cookie store make macOS ask for the login password, and when?
set -u
cd "$(dirname "$0")"; KC="$HOME/Library/Keychains/login.keychain-db"; export COOKIE_DIR="$RUNNER_TEMP/cookie"; mkdir -p "$COOKIE_DIR"
npm install --no-audit --no-fund --no-save electron@43.10.1 @electron/fuses@1.8.0 2>&1 | tail -1; node node_modules/electron/install.js 2>/dev/null
make() { # name, version, fuse
  ditto node_modules/electron/dist/Electron.app "$1.app"; mkdir -p "$1.app/Contents/Resources/app"; cp main.js package.json "$1.app/Contents/Resources/app/"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $2" "$1.app/Contents/Info.plist"
  npx --no-install electron-fuses write --app "$1.app" EnableCookieEncryption="$3" 2>&1 | grep -i cookie | tail -1
  codesign --force --deep --sign - "$1.app" 2>&1 | tail -1; codesign -dv "$1.app" 2>&1 | grep CDHash
}
make A 1.0.0 on; make B 2.0.0 on; make C 3.0.0 off
asked() { osascript -e 'tell application "System Events" to count windows of process "SecurityAgent"' 2>/dev/null || echo 0; }
try() { # app, what, extra switch
  local n=0; "./$1.app/Contents/MacOS/Electron" "--what=$2" ${3:-} > "out-$1-$2.log" 2>&1 & local p=$!
  for i in $(seq 1 45); do
    kill -0 $p 2>/dev/null || break
    if [ "$(asked)" != 0 ]; then n=$((n+1)); sleep 2
      osascript -e 'tell application "System Events" to tell process "SecurityAgent"' -e 'if (name of every button of window 1) contains "Deny" then' -e 'click button "Deny" of window 1' -e 'else' -e 'click button "Cancel" of window 1' -e 'end if' -e 'end tell' >/dev/null 2>&1; sleep 1; fi
    sleep 0.4
  done
  kill -9 $p 2>/dev/null
  echo "$1 $2 ${3:-}: macOS asked $n times | $(grep -h RESULT "out-$1-$2.log" || echo 'no result') $(grep -h -c -i 'keychain' "out-$1-$2.log") lines about the keychain"
}
try A cookie; security dump-keychain "$KC" 2>/dev/null | grep -E 'Safe Storage' | sort | uniq -c
try A fetch; try B idle; try B window; try B fetch-omit; try B request-omit; try B fetch; try B request; try B cookie; try B fetch --use-mock-keychain; try C fetch; try C cookie
true
