# Loop 4 review map

Hammer's review of `8246b97a` (`23bf5810c0dd679e4779a13bd25a529f18178b007783bb34aa7767ddb20794e9`) is folded in here, with the Sentinel log-manifest and redaction items.

| Item | What changed | Test |
| --- | --- | --- |
| H-1 | `prepareEvidenceDir` realpaths `--out` once. Later writes refuse only symlinks below that root. | `H-1 a symlinked TMPDIR ancestor is resolved once and a symlink below it is refused` |
| H-2 | `runLive` installs SIGINT, SIGTERM and SIGHUP. A signal aborts as `STRESS_INTERRUPTED` (exit 2), stops owned pids, and deletes the profile. | `H-2 runLive installs the signal handler, aborts as infra, and deletes the profile` |
| H-3 | Samples carry `atEpochMs` from the same clock as `top` rows. `top -pid` is started for the app and its helpers. | `H-3 energy samples and elapsed time share one clock, and top covers helpers` |
| H-4 | The stall gap subtracts the sleep that already elapsed, including the last sample. The fake clock adds ps/lsof overhead. | `H-4 stall check subtracts the measured sleep, including the last sample` |
| H-5 | Live runs refuse an app older than 7.1.0 unless `--app-commit` is on `KEYSTORE_FIX_COMMITS`. `--allow-unsafe-keystore` is the logged override. A `security` stub is first on `PATH` and exits 44. A `security` process in the app tree aborts the case. | `H-5 refuses an old app, accepts 7.1 and an allowlisted commit, and stubs security`; `H-5 aborts when security appears in the app process tree` |
| H-6 / M-1 | Evidence gets `before-run/asktoto-logs-manifest.json` only (name, size, mtime, sha256). A backup, when kept, is a sibling of `$OUT` with mode 0700/0600 and is not hashed. | `H-6 evidence keeps only the log manifest and a private backup stays outside it` |
| H-7 | `buildReport` keeps `app.bundleSha256`. An unpacked tree hashes `out/` plus `package.json`. | `H-7 buildReport keeps bundleSha256 and unpacked hash ignores the rest of the tree` |
| H-8 | README no longer says M4 launches, and it lists exit 6. A live run that measures nothing exits 6, not 4. | `H-8 a live run that measures nothing does not exit 4` |
| H-9 | The 1% draft-failure rule starts at 100 saves. | `H-9 the 1% draft rule waits for a minimum sample count` |
| H-10 | If stopping the app fails, `RESULT.md` is rewritten to `infra-error`. | `H-10 RESULT.md is updated when the app stop fails` |
| M-14 | `env.json` records free GiB. With `--devtools-ok`, raw leaks and footprint text is saved per phase. | `M-14 env.json keeps free GiB and devtools saves raw per-phase leaks and footprint` |
| short soak | `--short-soak` and `--short-soak 10m` bound M1 to 10 minutes and mark it not M1-complete. | `H-short-soak 10m mode is not a dry-run exit` |
| L-1 | Redaction covers Cookie, Set-Cookie, JSON token fields, Basic auth, JWTs, AKIA keys, and console error text. | `L-1 redacts Cookie headers`, `L-1 redacts Set-Cookie headers`, `L-1 redacts JSON token fields`, `L-1 redacts Authorization Basic`, `L-1 redacts JWT shapes`, `L-1 redacts AWS AKIA keys`, `L-1 redacts console error text` |

Exit codes: 0 measured pass, 1 product fail, 2 guard or infrastructure (including a signal abort), 3 blocked, 4 dry-run, 5 measured M1-partial, 6 live run that measured nothing.
