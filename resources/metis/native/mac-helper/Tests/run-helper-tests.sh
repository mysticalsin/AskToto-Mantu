#!/usr/bin/env bash
# Behavioural tests for the metis-mac-helper sidecar: compiles native/mac-helper/*.swift for the host
# architecture and drives the real binary through its argument parsing, proc-info, screen-metrics and ocr
# subcommands. Black-box on purpose: main.swift is top-level script code, so the contract worth pinning is
# the stdout/stderr/exit-code protocol the TypeScript consumers parse. macOS only.
# Usage: run-helper-tests.sh [work-dir]   (default: a fresh temp dir, removed on exit)
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
work="${1:-$(mktemp -d)}"
mkdir -p "$work"
[ -n "${1:-}" ] || trap 'rm -rf "$work"' EXIT
helper="$work/metis-mac-helper"
failures=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; failures=$((failures + 1)); }
# expect_exit <name> <expected-code> <actual-code>
expect_exit() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (exit $3, wanted $2)"; fi; }
py() { /usr/bin/python3 -c "$1"; }

swiftc -O -o "$helper" "$here/../main.swift" "$here/../ComputerControl.swift" || { echo "FAIL - compile main.swift"; exit 1; }

# --- entry-point argument parsing ------------------------------------------------------------------
err="$("$helper" 2>&1 >/dev/null)"; code=$?
expect_exit "no subcommand exits 1" 1 "$code"
case "$err" in *usage:*stall-watch*) pass "usage lists every subcommand" ;; *) fail "usage lists stall-watch: $err" ;; esac

err="$("$helper" bogus 2>&1 >/dev/null)"; code=$?
expect_exit "unknown subcommand exits 1" 1 "$code"
case "$err" in *"unknown command: bogus"*) pass "unknown subcommand is named" ;; *) fail "unknown subcommand message: $err" ;; esac

"$helper" transcribe >/dev/null 2>&1; code=$?
expect_exit "transcribe without a wav path exits 1" 1 "$code"

# --- stall-watch argument parsing (the long-running supervising mode) ------------------------------
err="$("$helper" stall-watch 2>&1 >/dev/null)"; code=$?
expect_exit "stall-watch with no options exits 1" 1 "$code"
case "$err" in *"usage: metis-mac-helper stall-watch --pid"*) pass "stall-watch prints its usage" ;; *) fail "stall-watch usage: $err" ;; esac

"$helper" stall-watch --pid 1 --alive "$work/alive" --capture-prefix "$work/cap" >/dev/null 2>&1; code=$?
expect_exit "stall-watch missing --stale-after-ms exits 1" 1 "$code"

"$helper" stall-watch --pid notanumber --alive "$work/alive" --capture-prefix "$work/cap" --stale-after-ms 1000 >/dev/null 2>&1; code=$?
expect_exit "stall-watch non-numeric --pid exits 1" 1 "$code"

"$helper" stall-watch --pid 1 --alive "$work/alive" --capture-prefix "$work/cap" --stale-after-ms 1000 >/dev/null 2>"$work/err"; code=$?
expect_exit "stall-watch refuses a --pid that is not its parent" 1 "$code"
if grep -q "is not this helper's parent" "$work/err"; then pass "stall-watch names the parent mismatch"; else fail "stall-watch parent-mismatch message"; fi

# --- supervise argument parsing (setup failures exit 125, never the child's status) ----------------
err="$("$helper" supervise 2>&1 >/dev/null)"; code=$?
expect_exit "supervise with no options exits 125" 125 "$code"
case "$err" in *"usage: metis-mac-helper supervise --parent"*) pass "supervise prints its usage" ;; *) fail "supervise usage: $err" ;; esac

"$helper" supervise --parent notanumber -- /usr/bin/true >/dev/null 2>&1; code=$?
expect_exit "supervise non-numeric --parent exits 125" 125 "$code"

"$helper" supervise --parent $$ >/dev/null 2>&1; code=$?
expect_exit "supervise without '-- <cmd>' exits 125" 125 "$code"

"$helper" supervise --parent $$ -- >/dev/null 2>&1; code=$?
expect_exit "supervise with an empty command exits 125" 125 "$code"

"$helper" supervise --parent 1 -- /usr/bin/true >/dev/null 2>"$work/err"; code=$?
expect_exit "supervise refuses a --parent that is not its parent" 125 "$code"
if grep -q "is not this helper's parent" "$work/err"; then pass "supervise names the parent mismatch"; else fail "supervise parent-mismatch message"; fi

# A valid invocation reaches supervision: the child runs and its exit status is passed through.
# The wrapper shell passes its own pid as --parent; the trailing exit keeps it from exec-ing the helper away.
sh -c '"$0" supervise --parent $$ -- /bin/sh -c "exit 7"; exit $?' "$helper" >/dev/null 2>&1; code=$?
expect_exit "supervise exits with the child's status" 7 "$code"

# --- proc-info -------------------------------------------------------------------------------------
"$helper" proc-info >/dev/null 2>&1; code=$?
expect_exit "proc-info without a pid exits 1" 1 "$code"

out="$("$helper" proc-info abc)"; code=$?
expect_exit "proc-info non-numeric pid exits 0" 0 "$code"
if [ -z "$out" ]; then pass "proc-info non-numeric pid prints nothing"; else fail "proc-info non-numeric pid printed: $out"; fi

out="$("$helper" proc-info 2147483646)"; code=$?
expect_exit "proc-info dead pid exits 0" 0 "$code"
if [ -z "$out" ]; then pass "proc-info dead pid prints nothing"; else fail "proc-info dead pid printed: $out"; fi

sleep 30 &
child=$!
out=""
for _ in $(seq 1 100); do
  out="$("$helper" proc-info "$child")"
  if printf '%s' "$out" | py '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
sys.exit(0 if d.get("exeRealpath", "").endswith("/sleep") else 1)
' >/dev/null 2>&1; then
    break
  fi
  sleep 0.05
done
kill "$child" 2>/dev/null; wait "$child" 2>/dev/null
if printf '%s' "$out" | CHILD="$child" PARENT="$$" py '
import json, os, re, sys
d = json.load(sys.stdin)
assert d["pid"] == int(os.environ["CHILD"]), d
assert d["ppid"] == int(os.environ["PARENT"]), d
assert d["pgid"] > 0, d
assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", d["osStartTime"]), d["osStartTime"]
assert d["exeRealpath"].endswith("/sleep"), d["exeRealpath"]
assert d["args"][-1] == "30", d["args"]
'; then pass "proc-info reports pid, ppid, pgid, UTC start time, exe and args"; else fail "proc-info identity JSON: $out"; fi

# --- screen-metrics --------------------------------------------------------------------------------
out="$("$helper" screen-metrics)"; code=$?
expect_exit "screen-metrics exits 0" 0 "$code"
if printf '%s' "$out" | py '
import json, sys
d = json.load(sys.stdin)
assert list(d) == ["screens"], list(d)
keys = {"displayID", "frame", "visibleFrame", "safeAreaInsetTop", "auxLeftWidth", "auxRightWidth", "notchWidth", "backingScaleFactor"}
for s in d["screens"]:
    assert set(s) == keys, sorted(s)
    assert len(s["frame"]) == 4 and len(s["visibleFrame"]) == 4, s
    assert s["backingScaleFactor"] >= 1, s
    assert 0 <= s["notchWidth"] <= s["frame"][2], s
    if s["auxLeftWidth"] == 0 and s["auxRightWidth"] == 0:
        assert s["notchWidth"] == 0, s
'; then pass "screen-metrics JSON has the documented shape and a zero notch on notch-less screens"; else fail "screen-metrics JSON: $out"; fi

# --- ocr -------------------------------------------------------------------------------------------
"$helper" ocr "$work/missing.png" >/dev/null 2>"$work/err"; code=$?
expect_exit "ocr on a missing file exits 1" 1 "$code"
printf 'not an image' | "$helper" ocr - >/dev/null 2>"$work/err"; code=$?
expect_exit "ocr on non-image stdin exits 1" 1 "$code"

if swift "$here/make-ocr-fixture.swift" "$work/fixture.png"; then
  out="$("$helper" ocr "$work/fixture.png")"; code=$?
  expect_exit "ocr exits 0 on a rendered image" 0 "$code"
  # Vision boxes are normalized with a bottom-left origin, so the line drawn nearer the top of the image
  # has the LARGER y; the TypeScript consumer sorts descending on it.
  if printf '%s' "$out" | py '
import json, sys
d = json.load(sys.stdin)
assert (d["width"], d["height"]) == (900, 500), d
by_text = {l["text"].strip().upper(): l for l in d["lines"]}
top, bottom = by_text["TOP LINE"], by_text["BOTTOM LINE"]
for l in (top, bottom):
    x, y, w, h = l["box"]
    assert 0 <= x and 0 <= y and w > 0 and h > 0 and x + w <= 1 and y + h <= 1, l
    assert 0 <= l["confidence"] <= 1, l
assert top["box"][1] > bottom["box"][1], (top, bottom)
ordered = sorted(d["lines"], key=lambda l: -l["box"][1])
assert [l["text"].strip().upper() for l in ordered][:2] == ["TOP LINE", "BOTTOM LINE"], ordered
'; then pass "ocr boxes are normalized bottom-left and sort top-to-bottom by descending y"; else fail "ocr box order: $out"; fi
else
  fail "render ocr fixture"
fi

# --- code-identity (read-only; M2-0429) ------------------------------------------------------------
"$helper" code-identity >/dev/null 2>&1; code=$?
expect_exit "code-identity without a path exits 1" 1 "$code"
"$helper" code-identity "$work/missing.app" >/dev/null 2>&1; code=$?
expect_exit "code-identity on a missing path exits 1" 1 "$code"

# An explicitly ad-hoc-signed copy, so the result does not depend on the runner's linker defaults.
cp "$helper" "$work/adhoc-bin"
if codesign --force --sign - "$work/adhoc-bin" >/dev/null 2>&1; then
  out="$("$helper" code-identity "$work/adhoc-bin")"; code=$?
  expect_exit "code-identity exits 0 on ad-hoc code" 0 "$code"
  expected="$(codesign -dvvv "$work/adhoc-bin" 2>&1 | sed -n 's/^CDHash=//p')"
  if printf '%s' "$out" | EXPECTED="$expected" py '
import json, os, re, sys
d = json.load(sys.stdin)
assert set(d) == {"identifier", "cdhash", "teamId", "adhoc"}, sorted(d)
assert d["adhoc"] is True, d
assert re.fullmatch(r"[0-9a-f]{40}", d["cdhash"]), d["cdhash"]
assert d["cdhash"] == os.environ["EXPECTED"].lower(), (d["cdhash"], os.environ["EXPECTED"])
assert d["teamId"] == "", d
'; then pass "code-identity reports adhoc and the same 40-hex cdhash codesign shows"; else fail "code-identity JSON: $out"; fi
else
  fail "ad-hoc sign the code-identity fixture"
fi

# --- bundle-copies (read-only; M2-0429) ------------------------------------------------------------
"$helper" bundle-copies >/dev/null 2>&1; code=$?
expect_exit "bundle-copies without a bundle id exits 1" 1 "$code"

out="$("$helper" bundle-copies com.mantu.asktoto.helper-test-missing)"; code=$?
expect_exit "bundle-copies exits 0 for an unknown bundle id" 0 "$code"
if printf '%s' "$out" | py '
import json, sys
assert json.load(sys.stdin) == {"copies": []}
'; then pass "bundle-copies reports no copies for an unknown bundle id"; else fail "bundle-copies unknown id JSON: $out"; fi

out="$("$helper" bundle-copies com.apple.finder)"; code=$?
expect_exit "bundle-copies exits 0 for Finder" 0 "$code"
if printf '%s' "$out" | py '
import json, sys
d = json.load(sys.stdin)
assert list(d) == ["copies"], list(d)
assert d["copies"], d
for c in d["copies"]:
    assert set(c) == {"path", "version"}, c
assert any(c["path"].endswith("/Finder.app") for c in d["copies"]), d
'; then pass "bundle-copies lists path + version for every copy LaunchServices knows"; else fail "bundle-copies Finder JSON: $out"; fi

# --- watch-modifiers (V01; the voice hold chord, permission-free polling) ---------------------------
err="$("$helper" 2>&1 >/dev/null)"
case "$err" in *usage:*watch-modifiers*) pass "usage lists watch-modifiers" ;; *) fail "usage lists watch-modifiers: $err" ;; esac
"$helper" watch-modifiers --interval-ms abc >/dev/null 2>&1; code=$?
expect_exit "watch-modifiers rejects a non-numeric interval" 1 "$code"
"$helper" watch-modifiers --bogus 1 >/dev/null 2>&1; code=$?
expect_exit "watch-modifiers rejects an unknown option" 1 "$code"
"$helper" watch-modifiers --interval-ms >/dev/null 2>&1; code=$?
expect_exit "watch-modifiers rejects an option without a value" 1 "$code"
"$helper" watch-modifiers --interval-ms 40 >"$work/wm.out" 2>"$work/wm.err" &
wm_pid=$!
sleep 0.5
kill "$wm_pid" 2>/dev/null; wait "$wm_pid" 2>/dev/null
first="$(head -n 1 "$work/wm.out")"
if printf '%s\n' "$first" | grep -Eq '^m [0-9]{1,4} [0-9]{1,10}$'; then pass "watch-modifiers prints one well-formed initial line"; else fail "watch-modifiers first line: '$first' ($(cat "$work/wm.err"))"; fi
if [ "$(grep -Evc '^m [0-9]{1,4} [0-9]{1,10}$' "$work/wm.out")" = "0" ]; then pass "watch-modifiers prints only protocol lines (no key identity)"; else fail "watch-modifiers stray output: $(cat "$work/wm.out")"; fi

# --- calendar (G65; EventKit). Only the read-only status and an input-rejection path run here: this script never
# --- calls calendar-access-ask (it would raise the Calendar prompt) and never reaches a save. -----------
err="$("$helper" 2>&1 >/dev/null)"
case "$err" in *usage:*calendar-event-create*) pass "usage lists the calendar subcommands" ;; *) fail "usage lists calendar: $err" ;; esac
out="$("$helper" calendar-status 2>/dev/null)"; code=$?
expect_exit "calendar-status exits 0" 0 "$code"
if printf '%s' "$out" | py 'import json,sys
d = json.load(sys.stdin)
assert set(d) == {"status"}, d
assert d["status"] in {"notDetermined", "denied", "restricted", "writeOnly", "fullAccess"}, d
'; then pass "calendar-status prints one {status} object and never prompts"; else fail "calendar-status JSON: $out"; fi
"$helper" calendar-event-read >/dev/null 2>&1; code=$?
expect_exit "calendar-event-read without an id exits 1" 1 "$code"
out="$(printf '{"subject":"x","startIso":"nope","endIso":"nope"}' | "$helper" calendar-event-create 2>/dev/null)"; code=$?
expect_exit "calendar-event-create rejects bad input with exit 0" 0 "$code"
if printf '%s' "$out" | py 'import json,sys
d = json.load(sys.stdin)
assert d == {"ok": False, "error": "bad_input"}, d
'; then pass "calendar-event-create refuses unparseable times before touching EventKit"; else fail "calendar-event-create bad_input JSON: $out"; fi

# --- ax-focus-snapshot / ax-insert (G23): protocol only; no field of any app is ever written ----------------------
snap="$("$helper" ax-focus-snapshot 2>"$work/ax.err")"; code=$?
expect_exit "ax-focus-snapshot exits 0" 0 "$code"
if printf '%s' "$snap" | py 'import json,sys; d=json.load(sys.stdin); assert d["status"] in ("ok","permission","no_focus"); assert "value" not in d and "text" not in d'; then pass "ax-focus-snapshot prints a status and never the field text"; else fail "ax-focus-snapshot output: $snap"; fi

out="$(printf 'not json' | "$helper" ax-insert 2>/dev/null)"; code=$?
expect_exit "ax-insert with a malformed request exits 0" 0 "$code"
if printf '%s' "$out" | py 'import json,sys; d=json.load(sys.stdin); assert d["outcome"]=="refused" and d["reason"]=="invalid_request" and d.get("textHash") is None and d["attempted"] is False'; then pass "ax-insert refuses a malformed request"; else fail "ax-insert malformed: $out"; fi

out="$(printf '{"pid":1,"processStartMs":1,"windowId":"w","token":"t","valueHash":"%s","valueLength":0,"selectionLocation":0,"selectionLength":0,"text":"synthetic","allowPaste":true}' "$(printf 'a%.0s' $(seq 64))" | "$helper" ax-insert 2>/dev/null)"; code=$?
expect_exit "ax-insert with a request that matches no field exits 0" 0 "$code"
if printf '%s' "$out" | py 'import json,sys; d=json.load(sys.stdin); assert d["outcome"]=="refused" and d["reason"] in ("permission","target_changed","secure_field") and d["method"]=="none" and d["attempted"] is False'; then pass "ax-insert writes nothing for a field it cannot match"; else fail "ax-insert unmatched: $out"; fi

# --- ax-control (G38; the Métis-owned Accessibility helper). None of this needs the Accessibility grant and nothing
# --- here snapshots or acts on a real window: malformed requests, the never-drive list and stale tokens are all
# --- refused before any Accessibility call, and a snapshot of pid 1 (never frontmost) is refused with permission or
# --- not_frontmost, whichever the host's grant state is.
err="$("$helper" 2>&1 >/dev/null)"
case "$err" in *usage:*ax-control*) pass "usage lists ax-control" ;; *) fail "usage lists ax-control: $err" ;; esac
"$helper" ax-control --bogus >/dev/null 2>&1; code=$?
expect_exit "ax-control rejects an argument" 1 "$code"

HELPER="$helper" /usr/bin/python3 - <<'PYEOF'
import json, os, subprocess, sys

STALE_ELEMENT = "0" * 32  # synthetic: never issued by the helper
WINDOW = "w0123456789abcdef"
def act(i, **kw):
    base = {"v": 1, "id": i, "op": "act", "pid": 4242, "processStartMs": 1700000000000, "windowId": WINDOW,
            "revision": 1, "token": STALE_ELEMENT, "action": "press"}
    base.update(kw)
    return base

cases = [
    # (name, request line, expected id, expected fields)
    ("hello", {"v": 1, "id": "h1", "op": "hello"}, "h1", {"op": "hello", "status": "ok"}),
    ("not json", "this is not json", "invalid", {"op": "error", "status": "refused", "reason": "invalid_request"}),
    ("wrong version", {"v": 2, "id": "a1", "op": "hello"}, "a1", {"status": "refused", "reason": "invalid_request"}),
    ("unknown op", {"v": 1, "id": "a2", "op": "click"}, "a2", {"status": "refused", "reason": "invalid_request"}),
    ("bad id", {"v": 1, "id": "has space", "op": "hello"}, "invalid", {"status": "refused", "reason": "invalid_request"}),
    ("snapshot without a pid", {"v": 1, "id": "s1", "op": "snapshot", "bundleId": "com.apple.finder"}, "s1",
     {"op": "snapshot", "status": "refused", "reason": "invalid_request"}),
    ("snapshot of Metis itself", {"v": 1, "id": "s2", "op": "snapshot", "bundleId": "com.mantu.asktoto", "pid": 4242}, "s2",
     {"status": "refused", "reason": "denied_app"}),
    ("snapshot of a credential prompt", {"v": 1, "id": "s3", "op": "snapshot", "bundleId": "com.apple.SecurityAgent", "pid": 4242}, "s3",
     {"status": "refused", "reason": "denied_app"}),
    ("act with no snapshot is stale", act("t1"), "t1", {"op": "act", "status": "refused", "reason": "stale_token"}),
    ("act without a token", {k: v for k, v in act("t2").items() if k != "token"}, "t2", {"status": "refused", "reason": "invalid_request"}),
    ("act with a non-hex token", act("t3", token="zzzz"), "t3", {"status": "refused", "reason": "invalid_request"}),
    ("act with an unknown action", act("t4", action="drag"), "t4", {"status": "refused", "reason": "invalid_request"}),
    ("press carrying a value", act("t5", value="x"), "t5", {"status": "refused", "reason": "invalid_request"}),
    ("set-value without a value", act("t6", action="set-value"), "t6", {"status": "refused", "reason": "invalid_request"}),
    ("set-value that is too long", act("t7", action="set-value", value="a" * 4001), "t7", {"status": "refused", "reason": "value_too_large"}),
    ("act with a zero revision", act("t8", revision=0), "t8", {"status": "refused", "reason": "invalid_request"}),
    ("release", {"v": 1, "id": "r1", "op": "release"}, "r1", {"op": "release", "status": "ok"}),
]
lines = [c[1] if isinstance(c[1], str) else json.dumps(c[1]) for c in cases]
# A snapshot of pid 1 (launchd is never the frontmost app); then an act that must still be stale.
extra = [json.dumps({"v": 1, "id": "p1", "op": "snapshot", "bundleId": "com.apple.finder", "pid": 1}),
         json.dumps(act("t9"))]
proc = subprocess.Popen([os.environ["HELPER"], "ax-control"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE, text=True)
try:
    out, err = proc.communicate("\n".join(lines + extra) + "\n", timeout=30)
except subprocess.TimeoutExpired:
    proc.kill()
    print("FAIL - ax-control did not exit when stdin closed")
    sys.exit(1)
failed = 0
def check(name, ok, detail=""):
    global failed
    if ok:
        print("ok   - ax-control " + name)
    else:
        failed += 1
        print("FAIL - ax-control " + name + (": " + str(detail) if detail else ""))
check("exits 0 when stdin closes", proc.returncode == 0, proc.returncode)
check("writes nothing to stderr", err == "", err)
replies = [json.loads(l) for l in out.splitlines()]
check("answers every request exactly once, in order", len(replies) == len(cases) + len(extra), len(replies))
for (name, _, want_id, want), reply in zip(cases, replies):
    ok = reply.get("v") == 1 and reply.get("id") == want_id and all(reply.get(k) == v for k, v in want.items())
    check(name, ok, reply)
if len(replies) == len(cases) + len(extra):
    hello = replies[0]
    check("hello reports trusted and secureInput booleans without prompting",
          isinstance(hello.get("trusted"), bool) and isinstance(hello.get("secureInput"), bool), hello)
    snap = replies[len(cases)]
    check("snapshot of a process that is not in front is refused", snap.get("status") == "refused"
          and snap.get("reason") in ("permission", "not_frontmost") and "nodes" not in snap, snap)
    check("act after a refused snapshot is stale", replies[len(cases) + 1].get("reason") == "stale_token", replies[-1])
sys.exit(1 if failed else 0)
PYEOF
code=$?
if [ "$code" -ne 0 ]; then failures=$((failures + 1)); fi

# Closing stdin is the way Métis stops the helper; it must not linger.
sleep_probe="$(printf '' | "$helper" ax-control >/dev/null 2>&1; echo $?)"
expect_exit "ax-control exits 0 on an empty stdin" 0 "$sleep_probe"

if [ "$failures" -eq 0 ]; then echo "all helper tests passed"; exit 0; fi
echo "$failures helper test(s) failed"
exit 1
