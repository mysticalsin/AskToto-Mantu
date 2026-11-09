# Cap4 INTEGRATE LOCK — one DockPanel
**When:** 2026-09-20 19:21 ET  
**CoS:** Ultron  
**Trigger:** Claude #188 note + Tony "follow what Codex is doing too"

## The conflict
| Lane | Tip / PR | DockPanel |
| --- | --- | --- |
| Cap4 feel (RF/Ultron DESIGN) | `9fb913f1` / PR #191 | Thin glass launcher: Ask field + Listen/Capture/Intelligence rows + Settings footer (~142 LOC). READY-FOR-FEEL. |
| Claude #188 | `claude/dock-panel-design` @ `ac57a4e3` / PR #188 | Full Ask sidecar: header / answer body / composer, BarProps parity, Invisible rest, Copy answer, New meeting (~396 LOC). |
| Codex / RocketFuel | `.rocket-fuel/PLAN.md` G5 r13 APPROVED | Same product intent as #188: tall right-edge **chat** sidecar, not a rotated bar. |

Two components for one surface. Stop deepening either in parallel.

## Ultron call (locked)

1. **Product surface winner = PR #188 DockPanel** (full chat sidecar). Matches Tony "best side box", Codex PLAN, and Bar capability parity.
2. **Geometry / Cap4 placement baseline stays** from the Cap4 tip lineage (`e091` to `9fb`): right-edge dock layout, revealWidth, peek rail, CAP4-SIDEBOX glass tokens where they do not fight #188 layout.
3. **Integrate once:** rebase/cherry #188 onto tip that already has Cap1-3 + Cap4 geometry (prefer `codex/review-release-1.9.1` @ `9fb913f1` or successor). Resolve `DockPanel.tsx` / dock CSS **favoring #188**. Keep Cap4 Settings Placement + Invisible rest from #188. Drop PR #191 thin DockPanel after integrate (close/supersede).
4. **Codex role:** Integrator review of that single merge only — follow `.rocket-fuel/PLAN.md`. No third DockPanel. No parallel Cap4 UI rocks until integrate tip is READY-FOR-FEEL.
5. **Claude:** STOP adding features to #188 until integrate lands. Invisible / Copy / New meeting already in; next commit is the rebase onto Cap4 tip, nothing else.
6. **Tony eye** moves to the **post-integrate** tip (not re-stamping thin `9fb913f1` alone).
7. Pack HOLD. Phase 2 E2E still PAUSED until post-integrate Tony eye + Ultron stamp.

## Keep / drop
| Keep from #188 | Keep from Cap4 9fb | Drop |
| --- | --- | --- |
| Full header/body/composer DockPanel | right-edge placement + reveal/peek geometry | Thin 4-row DockPanel as final product |
| Invisible rest (paint-only; hit band identical) | CAP4-SIDEBOX glass tokens if compatible | Dual PRs fighting |
| Copy answer (truthful clipboard) | Cap2 Ear top-center (not dock-scoped) | Fake Listening / Right-edge hint |
| New meeting (handler-gated) | Cap3 stand clamp | |

## ETA
Integrate tip READY-FOR-FEEL: **~8:15–8:45pm ET** if Claude rebase + Codex review start now.
