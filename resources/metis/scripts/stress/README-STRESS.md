# Metis desktop stress harness

Runnable harness for Hammer stress pack v1, cases M1 through M8. It launches only the app you pass, on an isolated temp profile, and writes machine-readable evidence. Product code is not involved.

Run these from `resources/metis` on Tony's Mac. Do not point `--app` or `--unpacked` at `/Applications`, `~/Developer/Metis*` or `~/dev/*`.

Packaged app:

```bash
npm run stress:mac -- --app /absolute/path/to/Metis.app --out "$TMPDIR/metis-stress-results"
```

Unpackaged electron-vite build (after `npm run build` in that tree):

```bash
npm run stress:mac -- --unpacked /absolute/path/to/resources/metis --out "$TMPDIR/metis-stress-results"
```

One case:

```bash
npm run stress:mac -- --app /absolute/path/to/Metis.app --case M2 --out "$TMPDIR/metis-stress-results"
```

Debug port 9462 (the only other allowed port):

```bash
npm run stress:mac -- --app /absolute/path/to/Metis.app --port 9462 --out "$TMPDIR/metis-stress-results"
```

Dry run, no app launch. This is the Linux path as well:

```bash
npm run stress:mac -- --dry-run --out "$TMPDIR/metis-stress-dry-run"
```

Direct node form, same flags:

```bash
node scripts/stress/run.mjs --app /absolute/path/to/Metis.app --out "$TMPDIR/metis-stress-results"
node scripts/stress/run.mjs --unpacked /absolute/path/to/resources/metis --out "$TMPDIR/metis-stress-results"
node scripts/stress/run.mjs --dry-run --out "$TMPDIR/metis-stress-dry-run"
```

## Guards

- Free space must be at least 6 GiB or the run refuses to start.
- The debug port defaults to 9461. 9462 is allowed. 9334, 9341, 9342 and 9351 through 9354 are refused.
- The app is spawned directly with `--user-data-dir` and `ASKTOTO_USERDATA` under a fresh directory in `$TMPDIR`. The child `HOME` and `TMPDIR` are that same isolated tree.
- Stop is `SIGTERM` on the launched pid, wait up to 10 seconds, then `SIGKILL` if that same command is still alive. Child pids are signaled only while they are still children of that pid. `pkill`, `killall` and `open` are refused.
- The harness does not sign in, click OS permission prompts, call `spctl` or `tccutil`, read the keychain, or read app databases, cookies or session stores.
- `ci_motion_profile.py` cannot be invoked.
- Each case has the pack wall-clock cap. A timeout is retried once. The second timeout is recorded as `infra-error`.
- A non-loopback socket sampled from the launched pid aborts that case.
- M1 is a live soak of the full 2 h 15 min cap. M8 is scored from idle samples taken during M1. Live M2 through M7 stay `blocked` unless the product surface can be confirmed without an OS permission grant, a provider call, or a database read. Dry-run still executes every case's stimulus and thresholds on synthetic samples and labels the report `measured: false`.

## Evidence

`$OUT/results.json` has one entry per case: `pass`, `fail`, `infra-error` or `blocked`, plus metrics and timings. `$OUT/SUMMARY.md` is the table. Each `$OUT/<case>/` directory holds `metrics.csv`, `handles.csv`, `footprint`, `leaks`, `app-log-excerpt.txt`, `RESULT.md`, `screenshots/` and `SHA256SUMS`.

Exit 0 means every selected case passed. Exit 1 means a fail or a blocked case. Exit 2 means a guard refusal or an infrastructure error.
