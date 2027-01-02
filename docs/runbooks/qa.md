# Runbook: QA

How a change is proven before it reaches people. Tests never run on a developer's Mac (owner decision D-28, see
[`AGENTS.md`](../../AGENTS.md)): everything below runs in GitHub Actions and is read there. The targets, the limits and the
last results are in [ENTERPRISE-READINESS.md](../ENTERPRISE-READINESS.md).

## 1. The gates a pull request must pass

`build.yml` runs on every push and every pull request. A pull request into `main` needs three green checks: Quality on
Ubuntu, Quality on Windows, and Security & supply chain. They hold the type check, the bug ledger, the build, the whole
test suite, the audit of skipped tests, the architecture and layering rules, the dependency audit, the parts list and the
secret scan. The Mac job and the Windows package also run; the Mac job may wait long for a machine.

On a Mac only the type check itself is allowed, because it runs no code of the repository:

```bash
npx tsc --noEmit -p tsconfig.node.json
npx tsc --noEmit -p tsconfig.web.json
```

The other gates, by the names the jobs use: `npm run check:bugs`, `npm run check:skips`, `npm run check:architecture`,
`npm run check:layering`, `npm run check:colors`, `npm run check:workflow-pins`, `npm run lint:changed` and
`npm run format:changed`.

A few tests read a source file as text and run a piece of it. When such a piece uses a new name, the test's list of known
names needs it too: `src/main/live-completion.test.ts` and `src/main/recap-status-wiring.test.ts`.

## 2. The packaged Windows app

The job "Windows package" builds the installer and then uses it. It runs for pull requests into `main`, on `main`, and by hand.

| Step | Script | What it does | Fails the job |
|---|---|---|---|
| Measure | `scripts/qa/measure-packaged.mjs` | start, memory, processor at rest, first words of an answer; budgets in `scripts/qa/packaged-budgets.json` | yes |
| Install | `scripts/qa/windows-install-check.mjs` | silent install, start, silent uninstall, the person's data stays | yes |
| Weak PC | `scripts/qa/measure-weak-pc.mjs` | 2 processors, 4 GB, real speech into the microphone | yes |
| Walk | `scripts/qa/windows-walk.mjs` | 15 steps a person takes, from first start to delete | no, it reports |
| Long use | `scripts/qa/windows-long-use.mjs` | 2,000 saved meetings, twelve meetings in a row, eight things broken on purpose | no, it reports |

Every step starts the app at normal priority, as a click does. GitHub runs its own steps below that and a child inherits
it; the weak PC step fails when the app did not get normal priority.

The weak PC step waits for the speech model that belongs to the PC before it presses Start, for three minutes at most;
when the model is still missing then, the report says so. It names the engine that ran in the meeting. A weak PC gets
TinyASR: the step fails when it got another engine, when the four TinyASR files (70,291,291 bytes) are not there, or
when a second speech model was downloaded. With the full
installer, a meeting that starts before this model is there runs on Parakeet, which the installer carries. On such a PC
that takes about 0.4 GB more memory, so its figures must not be compared with the others. Once a meeting is saved, the full
installer listens to its recording a second time with Parakeet. The report shows that work apart: W1 holds only the meeting
(reports up to 2026-12-29 counted both).

The walk and the long use run only when the workflow is started by hand. This leaves the Mac out and takes 65 to 110
minutes:

```bash
gh workflow run build.yml --ref <branch> -f without_mac=true
```

Read the result without watching the run. The reports are small files of the run, kept for three days:

```bash
gh run view <run id> --json jobs --jq '.jobs[] | "\(.name): \(.conclusion)"'
```

```bash
gh run download <run id> -n metis-windows-walk -n metis-windows-long-use -n metis-windows-weak-pc -n metis-windows-measurements -D qa-report
```

The walk, the long use and the weak PC step also say whether a part of the app crashed on the way: the crash dumps in the
app's own folder, the unclean ends in its run log that the check did not force itself, and the Windows event log entries
that name one of the app's programs. Any number above 0 is red (in the walk and the long use, the row "Crashes on the way").

`walk.md` and `long-use.md` hold one row for each check with its verdict, its figures and what was seen, and one picture for
each row. A red row is a fault until its cause is known: the slow disk of a hosted PC can stop an app for seconds, and the
column "the app says it stopped" tells this from a fault of the app.

Before a release both must be green on the commit that is released, and the Mac job of `main` too.

## 3. The packaged Mac app

The job "macOS package" builds and measures the Mac app with the same budgets file. The release build also starts the
packaged app (`scripts/check-packaged-launch.mjs`) and, on Windows, its speech engine (`scripts/check-packaged-asr.mjs`).

## 4. Defects

Every defect a QA pass finds becomes a numbered row in [`docs/qa/BUG-LEDGER.md`](../qa/BUG-LEDGER.md). A row marked `FIXED`
names a regression test that cites its MQA id, or `npm run check:bugs` fails the build. The order is: a failing test, the
repair, and the test stays.

## 5. What needs a person or an outside account

Sound of a real call, a company-managed PC, a real Microsoft 365 tenant, a provider account and a signed installer cannot be
checked here. Report such a row as not run, with the step that would unblock it. Never count it as passed.
