# Specs

What Métis does, area by area, and the feature work in progress. Built with
[GitHub Spec Kit](https://github.com/github/spec-kit) v1.4.0, used **spec-anchored**: specs live with the code and
change with it, and the ceremony scales with the change. Rules for every change: `.specify/memory/constitution.md`.

## Where things are

| What | Where | Holds |
|---|---|---|
| Constitution | `.specify/memory/constitution.md` | Rules every change respects (boundaries, privacy, security, UI, quality gates, governance) |
| Area specs | `specs/<area>/spec.md` | How each part of the app behaves now: requirements (`AREA-FR-n`) and Given/When/Then criteria (`AREA-AC-n`) |
| Feature work | `specs/NNN-short-name/` | One substantial change: `spec.md`, `plan.md`, `tasks.md` (plus `research.md`, `data-model.md`, `contracts/` when useful) |
| Templates, scripts | `.specify/templates/`, `.specify/scripts/powershell/` | Spec Kit's, plus `area-spec-template.md` (ours) |
| Skills | `.claude/skills/speckit-*` | `/speckit-specify`, `/speckit-clarify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-analyze`, `/speckit-implement`, `/speckit-converge`, `/speckit-checklist`, `/speckit-constitution` |
| App code and its docs | `resources/metis/` | Code, `DESIGN.md` (UI contract), `docs/` (architecture, platform map, runbooks) |

## How much process a change gets

| Change | Steps |
|---|---|
| **Fix** (behaviour as specified, or a bug) | Failing test → code → check the area's criteria → update the spec only if behaviour changed |
| **Small feature** (a few files, one area) | Add the requirement and its criteria to the area spec → owner agrees → code → verify |
| **Feature** (new behaviour, several areas, or open design questions) | `/speckit-specify` → `/speckit-clarify` → owner approves the spec → `/speckit-plan` → `/speckit-tasks` → `/speckit-analyze` → `/speckit-implement` → verify against the criteria → fold the result into the area specs |

Every change: the constitution's quality gates, and the touched area spec matches the new behaviour.

## Writing criteria

- One behaviour each, observable in the app or through an API: **Given** a state, **When** an action, **Then** an outcome.
- Numbered per area (`LISTEN-AC-3`) so tests and reviews can point at them; a test covering one names it.
- "Checked by" says which test covers it, or "by hand".
- Platform-specific requirements are marked `(macOS)` or `(Windows)`.

## Areas (living specs)

From `.specify/templates/area-spec-template.md`. All drafts written from the code and docs on 2026-11-12; each becomes
Reviewed once the owner has read it. 238 requirements, 195 criteria, 182 covered by an existing test, 13 checked by
hand. Where docs and code disagreed, the spec follows the code and lists the gap under "Open questions".

| Area | Spec | Covers |
|---|---|---|
| Overlay | [`overlay/spec.md`](overlay/spec.md) | Window chrome (hide / island / bar), hotkeys, content protection, recording indicator, tray |
| Onboarding | [`onboarding/spec.md`](onboarding/spec.md) | First run, permissions, provider setup, walkthrough |
| Ask | [`ask/spec.md`](ask/spec.md) | Ask, Capture, Fact-check, providers and routing, modes, answer styles |
| Connectors | [`connectors/spec.md`](connectors/spec.md) | MCP, custom MCP, Microsoft 365, grants |
| Listen | [`listen/spec.md`](listen/spec.md) | Audio capture, on-device and cloud ASR, live transcript and suggestions, dictation, translation |
| Meetings | [`meetings/spec.md`](meetings/spec.md) | Meeting records, recap, history, import, export, calendar |
| Brain | [`brain/spec.md`](brain/spec.md) | Knowledge extraction, recall, graph, memory, Intelligence dashboard, data rights |
| Computer | [`computer/spec.md`](computer/spec.md) | Computer control, tasks, routines, screen observation and OCR |
| Platform | [`platform/spec.md`](platform/spec.md) | Settings, encryption, SSO, license, updates, lifecycle, egress, packaging |
| Services | [`services/spec.md`](services/spec.md) | Operator, Cloudflare proxy, license server, meeting bot |

## Features (Spec Kit folders)

`NNN-short-name/` from `/speckit-specify`.

| Feature | Folder | Status |
|---|---|---|
| Dismiss a field suggestion (Intelligence dashboard) | [`001-dismiss-field-suggestion/`](001-dismiss-field-suggestion/spec.md) | Built 2026-11-12 (spec, plan, tasks); folded into `brain/` |
| Deliver to Mantu Windows PCs through Intune | [`002-windows-intune-delivery/`](002-windows-intune-delivery/spec.md) | Spec, plan and tasks 2026-11-12; next: implement Phase 1 |
| A friendlier, simpler Métis (short first run, Dust sign-in prompt, 3-tool bar, Simple + Advanced settings) | [`003-friendly-app/`](003-friendly-app/spec.md) | Built 2026-11-19 (spec, plan, tasks); folded into `onboarding/`, `overlay/`, `ask/`, `services/`; next: check on Windows |

## Branches

Spec Kit names feature folders, but work stays on a topic branch (`ai/<topic>` or `fix/<slug>`), never `main`.

## Upgrading Spec Kit

```bash
uv tool install --force specify-cli --from git+https://github.com/github/spec-kit.git@vX.Y.Z
specify init --here --force --non-interactive --integration claude --script ps --ignore-agent-tools
```

Run from the repository root. It refreshes `.specify/templates`, `.specify/scripts` and `.claude/skills/speckit-*`;
check the diff and keep `.specify/memory/constitution.md`, `area-spec-template.md` and `specs/` as they were.
