# AGENTS.md — Métis (AskToto-Mantu)

Instructions for every coding agent working in this repository: OpenAI Codex, Cursor, Claude Code,
ChatGPT (GitHub plugin), Antigravity and humans. Keep it short enough to read every session.

## 1. Start every session here

1. Read the internal program relay baton — the live baton.
   It is fresher than git log. Honour its "Decisions made". (`_relay/` is git-ignored here because this repository is public.)
2. If you are working on Métis 2.0, the plan, ticket ledger and evidence live in the internal program tracker.
   Read its start-here document, then only the ticket you are assigned.
   Do not reload the whole plan or kit for every subtask. Program documents never go into this public repository.
3. Say in one line what you are resuming, then work.

**Goal-loop stall triage:** A repeated `ROUND_RESULT: progress` fingerprint is not proof of a repeated
failure. When whitespace/typechecks pass, the current loop hashes the same result text even after
successful commits. Read the executor's exact-tip receipts and compare failure identities, source
changes and remaining acceptance criteria before retrying work. Preserve completed slices and plan
the next unmet dependency; do not mark a package `blocked-tony` without a specific owner-only blocker.
Evidence-only rounds can make progress without changing HEAD. Before replanning after an unblock,
read the latest applicable `_relay/goal-loop/ASTRA-round-*.md` with the handoff and preserve accepted
slices. An outer gate summary is not a fresh failure receipt when that round did not run the gate;
check the recorded tip and natural exits. Keep historical receipts bound to their original tip.

## 2. What this repository is

Métis (npm package `asktoto`, bundle id `com.mantu.asktoto`) is an Electron + React + TypeScript desktop
meeting copilot / note-taker: a frameless, transparent, always-on-top overlay for macOS and Windows.

| Path | Role |
|---|---|
| `src/main/` | Electron main process: lifecycle, windows, IPC handlers, sidecars (local LLM, ASR, watchers), brain/recall data |
| `src/preload/` | contextBridge API exposed to the renderer (`window.toto`) |
| `src/renderer/` | React UI (overlay bar, panels, Review, History/Recall, Settings, onboarding) |
| `src/shared/` | Types and IPC channel contracts shared by main and renderer |
| `operator/` | Cloudflare Worker "Operator" admin backend (D1) + its client |
| `cloudflare-proxy/` | Cloudflare Worker proxy for provider traffic |
| `license-server/` | License service (separate `npm test`) |
| `intelligence/` | Mantu Intelligence sub-app bundle |
| `native-app/`, `native/` | Swift MetisKit / native macOS helper |
| `scripts/` | Build, packaging, release and gate scripts |
| `docs/` | Product and engineering docs, mapped in [`docs/README.md`](docs/README.md); runbooks in [`docs/runbooks/`](docs/runbooks/qa.md). Internal 2.0 program docs stay outside this public repository. |

## 3. Commands

Node `22.22.3` (`.nvmrc`). Install with `npm ci`.

**Hard rule: where tests may run (owner decision D-28, 2026-09-26): CI only.** At `2bf21f1c`, test processes
resolved the owner's real OneDrive meetings folder and quarantined the real brain index; M2-0001 fixed the resolution,
but the owner has decided that no repository test, script or app runs on any Mac (`npm test`, `npx vitest`,
`node --test`, `npm run dev`, `npm run typecheck`'s node checks included). Tests run only in GitHub Actions: push the
branch and read the run with `gh run view`. `npx tsc --noEmit -p <tsconfig>` is allowed locally because it executes no
repository code. The commands below are subject to this rule.

**Scoped exception (Métis 2.12): D-28 lifted for Métis 2.12 by Tony 2026-10-19 07:52 BRT, local tests/builds/apps
allowed under isolation.** The original rationale above stands: a test run once resolved the owner's real OneDrive
meetings folder and quarantined the real brain index. So on Tony's Mac every repository test, script, build or app run
for 2.12 goes through `_relay/goal-loop/isolate.sh`. That gives it a throwaway HOME, userData (`ASKTOTO_USERDATA`)
and TMPDIR, empty OneDrive variables, stripped credentials, QA identity only (`com.mantu.asktoto.qa`), and one heavy
job at a time at nice 15. It aborts if any resolved path points at `~/Documents/brain`, `~/Library/Application Support`,
`~/Library/CloudStorage`, the Keychains or the installed Métis. A per-round tripwire fingerprints the real brain index
and stops the loop on any unexplained change. Outside the 2.12 goal loop, D-28 still applies as written.

**Isolation preflight:** an execution sandbox may deny `sysctl vm.loadavg` and `nice`/`setpriority` even when
the wrapper exits 0. Stop on either diagnostic; exit 0 alone is not a pass. Use the tool's normal approval
path to run the unchanged wrapper outside that execution sandbox, then verify readable load, sandbox-only
paths and child nice value at least 15 before running repository code. If approval is denied, record the
blocker; never bypass the wrapper or change security settings. Put the pinned Node 22.22.3 toolchain first
in `PATH` **before invoking the wrapper**, so its preflight and npm child processes use the same Node.
A portable toolchain belongs in the ignored goal-loop tools directory, outside its pruned run directories;
verify official archive checksums and preserve the receipt. Do not replace the system Node or change lockfiles.

| Purpose | Command |
|---|---|
| Type-check everything | `npm run typecheck` |
| All tests (desktop + proxy + operator + mode-skills lock) | `npm test` |
| One test file | `npx vitest run path/to/file.test.ts` |
| Dev app | `npm run dev` |
| Production bundle (no installer) | `npm run build` |
| Skipped-test audit | `npm run check:skips` |

`scripts/docs/verify-commands.mjs` resolves each command below against the release commit (a script, file or config it names
must exist there); it never runs them. The one-test-file example names a real test so it resolves.

```bash verify-dry
npm ci
npm run typecheck
npm test
npx vitest run scripts/docs/verify-commands.test.ts
npm run dev
npm run build
npm run check:skips
npx tsc --noEmit -p tsconfig.node.json
npx tsc --noEmit -p tsconfig.web.json
npx tsc --noEmit -p tsconfig.tests.json
gh run view
```

Never run `dist*`, `release*`, `installers*`, `deploy:operator`, `migrate:operator` or `embed-cloudflare-key`
scripts unless the ticket explicitly authorizes it: they embed keys, sign binaries, deploy or migrate.
Pushing a `v*` tag triggers the public release pipeline — never push tags.

## 4. Métis 2.0 program conventions

- **Ticket IDs.** Program tickets are `M2-0001`…, defined in the internal program tracker. Each ticket lists the kit
  references it satisfies (`TASK-027`, `UC-014`, `OBU-02`, `HMSTEP-05`, …) and review findings it closes
  (`L01-F3`, `B2-F1`, …). Never renumber or delete a ticket; mark it `CANCELLED` with a reason instead.
- **Branches.** `m2/M2-0001-short-slug` for program work, `fix/<slug>` for hotfixes. Branch from `main`.
- **Commits.** Conventional commits with the ticket id: `fix(recall): cap read concurrency [M2-0012]`.
- **Automation commit identity.** For authorized local agent commits, use the agent/tool name and the
  established non-personal address `codex@local.invalid` (used by the 2.12 loop since round 3). Missing
  Git identity configuration does not require owner credentials or a new approval. Pass the identity
  explicitly with `git -c user.name='<agent/tool>' -c user.email=codex@local.invalid commit ...`,
  through the isolation wrapper when hooks may execute. Never rely on Git's OS-derived personal
  identity. Preserve commits already shared with a remote; do not rewrite them to repair metadata.
- **Pull requests.** One ticket per PR, targeting `main`, using `.github/pull_request_template.md`. Keep a PR
  in draft until its Opus validation is recorded in the ticket. No direct pushes to `main`.
- **Ledger and merges.** Only the Opus orchestrator edits ticket status in `ledger/tickets.json` and merges PRs,
  in merge-queue order (M2-0188). Ask it to claim a ticket; do not change status yourself.
- **Evidence levels** (from the Stark method, distinct and unordered): `DESIGNED`, `LOCALLY_TESTED`,
  `HOST_CONFIGURED`, `LIVE_VERIFIED`, `ACCEPTED`, `MEASURED`. Claims use the software-architecture-engineer labels
  `OBSERVED`, `PROVIDED`, `DERIVED`, `ASSUMED`, `PROPOSED`, `UNKNOWN`. Anything that needs an outside account or owner
  is `BLOCKED_EXTERNAL` with the exact unblock step. Work that relies on an open decision (`needs_decision`) uses its
  recorded default and says so as `ASSUMED`.
- **No fakes in production paths.** No mock metrics, stub endpoints, guessed model IDs, placeholder receipts or
  "success" templates outside tests.
- **Tests first.** Reproduce a bug with a failing test before fixing it; keep the test.

## 5. Who does what

| Agent | Role |
|---|---|
| Claude Code (Opus) | Plans, validates every deliverable, implements design/animation work |
| Claude Code (Sonnet) | Implements ledger tickets in isolated worktrees |
| OpenAI Codex / ChatGPT | Independent audits and reviews; reviews never approve their own work |
| Cursor | Human-driven edits; follow the same tickets, branches and PR template |

A reviewer never approves work it wrote. A different model's agreement is not end-to-end proof — run the checks.

## 6. Guardrails

- No secrets, tokens, account IDs or personal emails in code, docs, commits, `_relay/` or PR text.
- Preserve existing security controls (IPC sender validation, content protection, encryption at rest, audit hash chain).
- Apple public signing/notarization is out of scope for the 2.0 program.
- Meeting content is private user data: never paste transcripts into issues, PRs, logs or prompts.

## 7. Code factory procedure (mandatory, Tony 2026-11-05)

Every change moves through these stations in order. A failed station sends the work back; nothing skips ahead.
This section adds stations and evidence on top of sections 3 to 6. It does not relax them: D-28, the branch,
PR, merge and identity rules of section 4, and the relay baton still apply as written.

`branch → ticket → fail-first → tests → gates → review → push → PR → staging → promote`

(A draft push to get a CI run belongs to fail-first, tests and gates; the push station is the final, verified one.)

| Station | Must be true | Keep as evidence |
|---|---|---|
| branch | A branch named per section 4 (`m2/M2-XXXX-slug` or `fix/<slug>`), cut from `main`, with no unrelated changes | base commit |
| ticket | The ticket exists in the program tracker (section 4) before any code; UI work also has a design note under `docs/design/` that follows `DESIGN.md` | ticket id |
| fail-first | The new tests are written before the code and fail without it (section 4, "Tests first"): commit the tests alone and run them where the tests station runs | failing run |
| tests | New and affected suites pass where section 3 allows them to run: GitHub Actions by default, or `_relay/goal-loop/isolate.sh` only inside the 2.12 goal loop | run link or wrapper output |
| gates | Typecheck, `npm run lint:changed`, `npm run format:changed` and the `*.contract.test.ts` suites pass in the same place as the tests. Outside CI and the 2.12 loop, only `npx tsc --noEmit -p <tsconfig>` runs locally | exact gate lines |
| review | A reviewer that did not write the change reads the diff, not the author's notes (section 5). Blocking means correctness, security, privacy or data loss; blocking findings are fixed and re-reviewed | findings and resolution |
| push | The remote branch is read back and its file contents and modes match what was tested | remote head |
| PR | One ticket per PR, targeting `main`, from the PR template, kept in draft until the Opus validation is recorded (section 4) | PR link |
| staging | A green, validated draft PR. Staging never means merging: no agent merges to `dev` or any integration branch | PR state |
| promote | The merge follows section 4 (Opus orchestrator, merge-queue order) and only after Tony's recorded approval | merge commit |

Pushing the branch to get a CI run is part of the fail-first, tests and gates stations, not a skip ahead: when
tests can only run in CI, push the draft branch and use that run as their evidence. The push station is the final
push of the reviewed head, read back from the remote. Record progress and blockers in `_relay/HANDOFF.md`
under the relay baton rules below.

**Azure DevOps mirror (VibeApps).** The canonical remote is GitHub (section 3); the Azure DevOps VibeApps repo is a
mirror. Changes pushed through its MCP gateway still pass every station. The gateway only accepts branch names that
start with `ai/`, so name those `ai/M2-XXXX-slug` or `ai/fix-<slug>`; the same work keeps its section 4 name on GitHub. Never use its merge-into-`dev` tool or the
VibeApps dev deployment for this repo without Tony's explicit approval. It writes every file as `644`, so an executable such as
`license-server/deploy/run.sh` loses its mode: change those through a normal git push or the web editor, then read
the mode back. It refuses `.env*` paths; never commit a real `.env` and never work around the refusal. Azure DevOps
did not save a PR description over 4,000 characters (observed 2026-11-05): keep them shorter and read them back.

## Relay Baton — shift handoff (MANDATORY)

This project uses the internal relay baton as shared memory between AI tools (Claude Code, Codex, Cursor, Antigravity, Xcode). Treat every session as a shift:

1. **Shift start:** Read `_relay/HANDOFF.md` BEFORE anything else. It is the freshest ground truth. Honor the "Decisions made" section — do not relitigate settled decisions. Tell the user in one line what you're resuming.
2. **During:** Update `HANDOFF.md` at milestones and the moment you hit a blocker.
3. **Shift end:** Archive the current baton to `_relay/archive/<YYYY-MM-DD-HHMM>-<your-tool-name>.md`, then rewrite `HANDOFF.md` as a fresh snapshot: frontmatter (project, shift n+1, agent, updated, status) + sections: **Current state** (verifiable facts), **Done this shift**, **Blockers** (exact errors), **Next steps** (ordered, executable without conversation context), **Decisions made (don't relitigate)**, **Watch out**.

Rules: facts over narrative; name files/commands/errors; never delete `archive/`; no secrets in `_relay/`; commit `_relay/` to the private program repository, never to this public one.
