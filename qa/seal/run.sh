#!/bin/bash
set -u
cd "$(dirname "$0")"; KC="$HOME/Library/Keychains/login.keychain-db"; ITEM="asktoto Safe Storage"; export SEAL_DIR="$RUNNER_TEMP/seal"; mkdir -p "$SEAL_DIR"
npm install --no-audit --no-fund --no-save electron@43.10.1 >/dev/null 2>&1; node node_modules/electron/install.js 2>/dev/null
E=node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
run() { echo "== $1"; perl -e 'alarm shift; exec @ARGV' 60 "$E" . "$1" 2>&1 | grep -v -E "^\s*$|DevTools|GPU" | tail -5; }
security delete-generic-password -s "$ITEM" "$KC" >/dev/null 2>&1
run made-by-electron
echo "== the item Electron made"; security find-generic-password -s "$ITEM" "$KC" 2>&1 | grep -E 'acct|svce|desc|class'
security delete-generic-password -s "$ITEM" "$KC" >/dev/null 2>&1
security add-generic-password -a asktoto -s "$ITEM" -w "bWFkZS11cC1wYXNzd29yZA==" -A "$KC"
run known-password
echo "== read back: $(security find-generic-password -s "$ITEM" -w "$KC" 2>&1)"
true
