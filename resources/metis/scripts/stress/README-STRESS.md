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

One case, including the 2 h 15 min M1 soak on its own:

```bash
npm run stress:mac -- --app /absolute/path/to/Metis.app --cases M1 --out "$TMPDIR/metis-stress-results"
```

Bounded smoke, 10 minutes. This is not an M1-complete run:

```bash
npm run stress:mac -- --app /absolute/path/to/Metis.app --cases M1 --short-soak --out "$TMPDIR/metis-stress-short"
npm run stress:mac -- --app /absolute/path/to/Metis.app --cases M1 --short-soak 10m --out "$TMPDIR/metis-stress-short"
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
node scripts/stress/run.mjs --app /absolute/path/to/Metis.app --cases M1 --out "$TMPDIR/metis-stress-results"
node scripts/stress/run.mjs --app /absolute/path/to/Metis.app --cases M1 --short-soak 10m --out "$TMPDIR/metis-stress-short"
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
- M1 is a live soak of the full 2 h 15 min cap. `--cases M1` runs that soak on its own. `--short-soak` bounds a smoke (default 10 minutes, or `--short-soak 10m`) and labels it not M1-complete. M8 is scored from idle samples taken during M1. Live M2 through M7 stay `blocked` before the app starts.
- A dry-run prints `DRY-RUN: NOT MEASURED` and exits 4. Its rows are `not_measured`. The summary never counts them as passes. Exit 0 is only a live measured pass. Exit 1 is a product fail. Exit 2 is a guard or infrastructure error, including a signal abort and a harness network abort. Exit 3 is blocked with no product fail. Exit 5 is a measured M1-partial run. Exit 6 is a live run that measured nothing. A live run does not use exit 4.
- The packaged app's electron-log file still goes to `~/Library/Logs/asktoto` on macOS. The app has no switch to move that file. Before a live run the evidence directory gets only a manifest of that directory (name, size, mtime, sha256 per file). Log contents are not copied into the evidence and nothing in the source directory is deleted. If a backup is kept, it is a sibling of the evidence directory, with mode 0700 on directories and 0600 on files, and it is not hashed into the evidence. Stdout, stderr, leaks and footprint text saved in the evidence directory are scrubbed.
- `--app` must be a copy outside `/Applications`, `~/Developer/Metis*` and `~/dev/*`. The first Gatekeeper dialog, if the copy is quarantined, is the operator's to dismiss. The harness does not bypass it. A native TCC prompt is not visible to CDP. M1 is M1-partial: a draft-write soak, not a full capture meeting. `--use-mock-keychain` is passed on every launch. `leaks`, `footprint` and `sample` run only with `--devtools-ok`, after the operator has confirmed Developer Tools access, so they do not raise an authorization prompt.
- Live M2, M3, M4, M5, M6 and M7 are blocked before the app starts. `--substitute` runs those cases in Node and labels them `SUBSTITUTE-PASS` or `SUBSTITUTE-FAIL`. M8 is derived from M1 in the same run. A live run refuses to start unless the app version is 7.1.0 or newer, or `--app-commit` is on the keystore-fix allowlist. `--allow-unsafe-keystore` is the only override, and it is logged in `env.json`. The child `PATH` starts with a `security` stub that exits 44.
- `--out` must be under the temp directory or a directory passed with `--out-allow`. `--out-allow` must be absolute, must not be a symlink, and must sit under the temp directory or the home directory. A live run requires `--app-commit <sha>` for the app that was built. That value is `sourceCommit`. The harness checkout is `harnessCommit`.
- The child environment is an allowlist. `DYLD_*`, `LD_*`, `ELECTRON_*` and `NODE_OPTIONS` are not passed through. `ASKTOTO_LOCAL_KEYSTORE=1` is set so the app does not use the login Keychain. `--out` is realpath'd once up front, so a macOS temp directory under the `/var` symlink is accepted. Symlinks created below that resolved directory are refused. `leaks`, `footprint` and `sample` run only with `--devtools-ok`. Saved text is scrubbed, including Bearer tokens, Basic authorization, cookies, JSON token fields, JWTs, AWS AKIA keys and console error text.

## Evidence

`$OUT/results.json` has one entry per case: `pass` only for a measured live case, otherwise `DRY_RUN`, `NOT_MEASURED`, `fail`, `infra-error`, or `blocked`. `$OUT/SUMMARY.md` counts measured passes only. Each `$OUT/<case>/` directory holds `metrics.csv`, `handles.csv`, `footprint`, `leaks`, `app-log-excerpt.txt`, `RESULT.md`, `screenshots/` and `SHA256SUMS`.

Exit 0 means every selected live case passed. Exit 1 is a product fail. Exit 2 is a guard or infrastructure error, including a harness stop, a signal abort, or a network abort. Exit 3 is blocked and nothing failed. Exit 4 is a dry-run. Exit 5 is a measured M1-partial run, printed as `RESULT: M1-PARTIAL`. It is not a dry-run and it is not a full meeting pass. Exit 6 is a live run that measured nothing. A live run does not exit 4.
