# metis-win-helper

A small Windows program that answers the questions Métis would otherwise keep a PowerShell process for. A lasting
PowerShell costs about 100 MB and a console host; each new one takes 0.5 to 2 s to start.

One process per job. Métis starts it by its full path and reads its output:

| Command | Answer |
|---|---|
| `watch-frontmost <parentPid>` | `<window>\t<pid>\t<title>` when the window in front changes. |
| `watch-modifiers <intervalMs> <parentPid>` | `m <mask> <seq>` when a modifier key changes or another key or button goes down. A port of `resources/win-ax/metis-keywatch.ps1`. |
| `stat-attributes` | Reads NUL-separated UTF-8 paths on stdin, writes one JSON array: the file attributes of each, or `null`. |
| `process-links` | `<pid> <parent pid>` for every process. |
| `battery` | The charge in percent, or nothing. |

Exit codes: 0 done, the parent is gone or nobody reads any more; 2 unknown command or bad argument; 3 the job cannot
be done here. When it is missing, blocked or ends unexpectedly, the app does the same job with PowerShell
(`src/main/infra/process/win-helper.ts`).

## What it must never do

No keyboard or mouse hook, no injected input, no file written, no network. No key identity leaves `watch-modifiers`:
the answer holds which modifiers are down and a counter, never a key code. `stat-attributes` exits 3 rather than
guess: a file wrongly reported as on this PC makes Métis read a cloud-only file and hang.

## Build and check

Standard library only, no crates. The Windows functions are declared by hand in `src/win.rs`.

- Package build (Windows with Rust and the MSVC tools): `node scripts/build-win-helper.mjs` stages
  `resources/win-helper/metis-win-helper.exe`. The C runtime is linked in, so no Visual C++ package is needed.
- Tests: `cargo test --locked` here (the pure parts). `src/main/infra/process/win-helper.contract.test.ts` runs the
  real program on Windows, and `scripts/qa/win-helper-measure.mjs` prints it beside PowerShell.
- Reading the Windows code on another system: `RUSTFLAGS='--cfg metis_typecheck' cargo check`.
