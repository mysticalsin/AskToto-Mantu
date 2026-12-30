# CAP-30 Windows test plan (custom MCP stdio, Microsoft 365)

Scope: Windows behaviour of custom-MCP stdio servers and the Microsoft 365 read source. Fixtures are generated
temp files and loopback fakes. No real Microsoft endpoint, tenant id, client id or token is used anywhere.

## 1. Runs on Windows CI (real host)

The `scenarios` job of `windows-qa.yml` runs every file in `scripts/qa/windows-qa-scenarios.json`. Both files
below use `describe.runIf(process.platform === 'win32')`, so on macOS/Linux they report as skipped. The
job is dispatched by Codex or Tony, never by the builders.

`src/main/features/custom-mcp/win-spawn.win32.test.ts`
- real `.exe` spawn through `buildSpawn` (no shell);
- temporary `.cmd` fixture spawned only through `cmdShimSpawn` (`cmd.exe /d /s /c`, verbatim arguments);
- cmd.exe metacharacters (`& | ^ % " newline ( ) ! < >`) refused, and the injected command never runs;
- process-tree kill (`taskkill /T /F`) of a child and its grandchild, with no surviving pid;
- pin comparison is case-insensitive; 8.3 short name resolves to the long name (asserted only when 8.3 is
  enabled on the volume); paths over MAX_PATH compare consistently;
- trailing dot/space, stream names (`:x`, `::$DATA`, `:Zone.Identifier`), `\\?\` and `\\.\` device paths,
  `..` and bare names refused with fixed reason codes;
- scrubbed environment reaches a real child: no `NODE_OPTIONS`, `NODE_EXTRA_CA_CERTS`, secret-looking names,
  `COMSPEC` or `PATHEXT`; an `MCP_` variable passes.

`src/main/features/custom-mcp/stdio-transport.win32.test.ts`
- real JSON-RPC round trip with a generated Node server, clean close when stdin ends;
- stubborn server (ignores stdin end) plus grandchild: close escalates to the tree kill, no surviving pid;
- stderr is counted and never surfaced.

## 2. Runs on macOS through injected seams

These run in the normal suite through `platform`, `path.win32`, injected `spawn`, `killWindowsProcessTree`
and `realpath`. They prove the logic, not the OS behaviour.

- `win-spawn.test.ts`: path normalisation, extension and script-host rules, `npx` refusal, managed-Node
  mapping, `cmdShimSpawn` routing, kill-tree choice per platform, case-insensitive pin compare (injected realpath).
- `stdio-env.test.ts`: Windows allowlist, case-insensitive lookup, fixed `PATH`, hook/secret key refusal.
- `stdio-transport.test.ts`, `stdio-tool-list.test.ts`: transport with an injected fake child.
- `stdio-launch.test.ts`, `stdio-launch-paths.test.ts`, `stdio-pin-invocation.test.ts`: launch and hash pin
  with injected platform, ACL probe and filesystem.
- `policy.test.ts`: admin-file ACL trust through injected `evaluateAclTrust` results.

Not covered by seams: that real Windows realpath, `taskkill`, `cmd.exe` quoting and libuv argument handling
behave as the fakes assume. That is exactly what section 1 verifies.

## 3. Tried in the packaged app

Once, on 2026-12-29, on two hosted Windows machines with an administrator account. The company's policy file and the
servers were made up. Every button was pressed on the page, and Confirm with a real mouse click. This trial is not part of
CI.

- A program and a PowerShell 7 script under Program Files: Connect, Review and turn on, Use for Ask, a typed question. Each
  server was asked once and its text was in the request to the AI. The answer came after 0.6 seconds with the program and
  1.3 to 1.6 seconds with both.
- Without the tick the server was not asked. A knowledge server was asked for each question, as its row says.
- A program in a folder that everybody can write to was refused with `customMcp.stdioUntrustedAcl`, a program changed after
  approval with `customMcp.stdioNotPinned`. Neither was started, and the reason stood at the pressed button.
- While the app ran, a changed policy asked for a new review after 1.2 seconds, a withdrawn server was blocked after 0.6 to
  1.3 seconds, and one approved again was offered after 0.9 to 1.5 seconds.
- After Quit none of the started programs was left.

## 4. Owner-blocked: real machine or tenant required

1. After this work is on `main`, dispatch the `windows-qa.yml` `scenarios` job from `main` (the job only runs on
   `refs/heads/main` in the owner's repository) and read the result (Codex or Tony). The unit tests in section 2 already
   run on `windows-latest` on every push, through the quality matrix in `build.yml`; this job adds the real-host
   scenarios (`*.win32.test.ts`) that are skipped everywhere else.
2. NTFS ACL trust on an admin-installed server and on a world-writable folder, for a standard user on a real
   domain-joined machine (section 3 ran with an administrator account).
3. Corporate TLS inspection / enterprise root CA: not handled by the app; verify error classification on a
   machine behind an inspecting proxy.
4. Microsoft 365 against a real single-tenant Entra app: incremental consent for Mail.Read and Files.Read,
   Conditional Access, sign-out revocation, and DPAPI (`safeStorage`) persistence across a Windows user
   profile roam. Needs a tenant owned by Tony; none is available to builders.
5. Packaged NSIS install: the hash-pinned managed Node resolves for `command: node`.
6. Antivirus / SmartScreen behaviour on an unsigned stdio server binary.
