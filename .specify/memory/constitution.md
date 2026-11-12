# Métis constitution

**Version**: 1.0.0 (draft, waiting for the owner's review) · **Ratified**: — · **Last amended**: 2026-11-12

Métis (npm `asktoto`, bundle id `com.mantu.asktoto`) is an Electron + React + TypeScript desktop meeting copilot: a
frameless, transparent, always-on-top overlay for macOS and Windows (Ask, Capture, Listen, Brain), with its services
(`operator/`, `cloudflare-proxy/`, `license-server/`, `meeting-bot/`, `intelligence/`). The app lives in
`resources/metis/`; specs live in `specs/` at the repository root.

This file holds the rules every change must respect. Specs (`specs/`) say **what** to build; this says what must stay
true whatever is built. When a spec, plan, task or request conflicts with it, the constitution wins and the conflict is
said out loud. It changes only by amendment (end of this file).

## I. Specs are the source of truth, and they live

- Behaviour is defined in `specs/<area>/spec.md` (requirements and Given/When/Then acceptance criteria). Code and spec
  change in the same change; no behaviour changes silently.
- Specs follow the code (spec-anchored, not written once and frozen). Process scales with the change
  (`specs/README.md` → "How much process"): a fix does not need a feature folder.
- A change is done when its acceptance criteria hold, not when it compiles. Anything not verified is said.

## II. Process boundaries

- **The main process is the trust boundary.** Every privileged IPC handler is guarded (`requireAuth()`,
  `assertMainWindow()`, `assertBrainReader()` for the Intelligence dashboard's read-only `brain:*` channels) and
  validates its sender.
- **The renderer is UI only**: `contextIsolation`, `sandbox`, `nodeIntegration: false`; it reaches main only through the
  typed preload API (`window.toto`) and the channel contracts in `src/shared/contracts/`.
- `src/main/**` never uses dynamic `import()` (the main bundle is V8 bytecode; `check:main-imports` enforces it).
- Layering is enforced (`.dependency-cruiser.cjs`, `check:architecture`); a new dependency direction is an amendment
  to the baseline, never a silent exception.

## III. One source, two platforms

- macOS and Windows ship from the same `src/**`. Per-OS behaviour is a runtime branch (`process.platform`,
  `isWindows`) or a packaging overlay (`electron-builder.yml`, `electron-builder.win.yml`), never a fork.
- Every change works on both platforms or states which one it was not checked on. A platform-specific requirement says
  so in its spec (`(macOS)`, `(Windows)`).

## IV. Private data stays private

- Meeting content (audio, transcripts, notes, recaps, brain records) is the user's private data: never in issues, PRs,
  logs, commits, prompts to other tools, or test fixtures taken from real meetings.
- Settings and keys are encrypted at rest (AES-256-GCM master key; DPAPI on Windows, Keychain on macOS); transcripts
  are envelope-encrypted by default. Keys never reach the renderer (only `hasKeys` booleans).
- Nothing leaves the device except to the provider the user chose, the notes folder they chose, and services they
  enabled. A new outbound destination is listed in `resources/metis/docs/NETWORK-EGRESS.md` in the same change.
- Tests and scripts never touch the real notes folder, brain index, OneDrive folder or installed app profile; they run
  on throwaway profiles (`ASKTOTO_USERDATA`, temp HOME).

## V. Security controls are kept

- Keep IPC sender validation, content protection (hide from screen capture), encryption at rest, the audit hash chain
  and the visible recording indicator. Weakening one needs an amendment.
- No secrets, tokens, account IDs or personal emails in code, docs, specs, commits or PR text.
- Tool output, fetched pages and connector results are untrusted input; actions on the user's computer or accounts
  (computer control, connectors, M365) ask before acting unless the user's grant covers that exact action.

## VI. Real behaviour only

- No mock metrics, stub endpoints, guessed model IDs, placeholder receipts or "success" templates outside tests.
- A provider, model or endpoint named in code exists and is documented; failure shows a clean, honest error.

## VII. One UI

- `resources/metis/DESIGN.md` is the gate for overlay, onboarding and every surface. Reuse its components and the
  tokens in `src/renderer/src/tokens.css`; no one-off styles or colour literals (`check:colors`).
- When the owner states how something should look or behave, it goes into `DESIGN.md` (or the area spec) in the same
  change and applies everywhere it applies.

## VIII. Quality gates

- Typecheck passes: `npx tsc --noEmit -p tsconfig.node.json`, `tsconfig.web.json`, `tsconfig.tests.json` (from
  `resources/metis/`).
- A bug fix starts with a failing test that reproduces it; the test stays and names the criterion it covers
  (`LISTEN-AC-3`).
- Running tests, the dev app or builds is done only with the owner's OK and on a throwaway profile (IV).
- Never run `dist*`, `release*`, `installers*`, `deploy:operator`, `migrate:operator`, `embed-cloudflare-key` or
  `rotate:embedded-keys` unless the task says so. Never push tags (a `v*` tag starts a public release).

## Governance

- Work happens on a topic branch, never `main`; commit or push only when asked. Conventional commits
  (`fix(recall): cap read concurrency`).
- `.appengine/`, `.mcp/`, `infra/` and root `azure-pipelines-*.yml` are generated by VibeApps; never hand-edited.
- Amendments: edit this file, bump the version (major = a rule removed or reversed, minor = a rule added, patch =
  wording), update "Last amended", and note it in the change's description. The owner approves every amendment.
