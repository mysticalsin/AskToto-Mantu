# Design Specification: ExCom 100x Dashboard & Resonant Presence Modes

This specification extends `DESIGN.md` without modifying frozen contracts (`Hide`, `Island`, `Bar` default `jakub` orb, Coach right-edge ownership, screen-share `setContentProtection(true)`, or `tokens.css` single-source colors).

---

## 1. ExCom Adoption & Operator Dashboard (100x Upgrade)

### Currency & CFO Integrity (`E1` - `E3`)
- **Default reporting currency:** `EUR` (configurable in `operator_settings` to `EUR`, `USD`, `GBP`, `CHF`, `CAD`).
- **Explicit FX conversion:** `usdToCurrencyRate` stored in `operator_settings` (default `0.92` for `EUR`, `1.00` for `USD`, etc.). AI provider spend (metered in USD) converts to the reporting currency before computing Net Value, ROI Multiple, and the Value Waterfall. The active FX rate is printed on the Value Ledger and every Board Pack sheet.
- **SQL rollups & coverage honesty:** Replace row-capped JS loops (`listAsks(2000/5000)`, `listEvents(80)`) with D1 SQL `GROUP BY` rollups (`daily`, `provider`, `user`, `group`) so SSR and API match identically, fleets above 5,000 asks never truncate silently, and retention coverage (`Events 30d`, `Asks 90d`) is clearly disclosed.
- **Active usage vs passive heartbeat:** Separate `Installed / Seen` (heartbeat) from `Active Users` (sent at least 1 ask or meeting recap in the window) so passive installs never inflate Active Adoption %.
- **Overview accuracy:** Render actual monetized time-saved value on `Value`, move AI Spend to its own `AI Spend` tile, fix `provisionedUsers` vs `installedUsers` copy, and add a right Y-axis to the dual-series daily chart.

### Dummy-Proof Boardroom Hierarchy (`E4` - `E6`)
- **Three clean tabs inside `#impact`:**
  1. **Executive Brief (default):** Single-screen boardroom story containing: Headline Verdict, "What Changed This Period" (3 auto-generated data bullets), "Top 3 Actions / Decisions Needed", 4 non-duplicated Hero KPIs (Active Adoption, Net Value in EUR, ROI Multiple, Hours Saved), Rollout Target Bar, 5-Stage Adoption Funnel, EUR Value Waterfall, and BU RAG Scorecard.
  2. **Adoption & Enablement:** Weekly retention cohort heatmap, usage depth, geographic footprint map, fleet version health, license waste reclamation, and named change-management roster (hidden in ExCom/Viewer mode).
  3. **AI Unit Economics:** Provider & model cost breakdown, prompt-cache / local efficiency (fixed metric per gauge, never silently swapping), token metering coverage, and daily spend trend.
- **Plain English everywhere:** Replace engineering terms (`TTFT`, `Portal CF`, `request.cf`, `local/cli`, `once-string`, `last4`, `W0/W+1`) with plain business labels plus subtle `(?)` definition popovers.
- **Interactive cross-filtering & iPad touch:** Clicking a BU row, Funnel stage, or Country filters the dashboard with removable filter chips; `days`, `mode`, `tab`, `bu`, and `country` persist in URL hash/query params; floating `"Exit ExCom Mode"` pill stays accessible while scrolled; all chart/map tooltips respond to both hover and tap (`pointerdown`).

### Governance, Waste Reclamation, Exports & Ops Completeness (`E7` - `E13`)
- **Read-Only ExCom Viewer RBAC (`VIEWER_EMAILS`):** 3rd role tier (`owner` | `admin` | `viewer`). Viewers land directly on `#impact` in locked zero-PII ExCom mode with clean header chrome and zero access to destructive endpoints.
- **Targets, BU RAG & Waste Reclamation:** Configurable rollout targets (`targetAdoptionPct`, `targetHabitualPct`, `dormantThresholdDays`), Green/Amber/Red BU status + period deltas, and a **License Waste** card counting dormant licensed seats (`>14d`/`>30d`), monthly wasted cost, 1-click `"Export BU nudge list"`, and guarded `"Reclaim dormant seats"`.
- **Multi-Sheet Board Pack XLSX & Boardroom Print:** Multi-sheet workbook (`Executive Summary`, `BU Scorecard`, `Countries`, `AI Economics`, `Cohorts`, `Fleet Versions`) plus clean landscape `@media print` pagination with Mantu header and automatic PII stripping.
- **Operational completeness:** Proactive "Needs Attention" anomaly banner (expiring licenses 7d, BU drop >15%, outdated fleet >20%, failing connectors, speech relay warnings, LLM error spikes); live polling updating KPIs and rail badges with `"Updated HH:MM"`; full `#settings` form exposing all `operator_settings` keys; wired `#connectors` catalog/list UI; 5-step First-Run Admin Checklist; fixed Group search; CSV/XLSX buttons on Audit/Events/Sessions/Licenses; confirmation dialogs before Revoke/Remove/Delete; clean `#feedback` routing and zero em dashes.

---

## 2. Resonant Presence Modes & Voice Capabilities (`R1` - `R16`)

All visual tokens live exclusively in `src/renderer/src/tokens.css` (zero raw hex literals outside `tokens.css`). All indicators stay screen-share invisible (`setContentProtection(true)`), click-through unless explicitly hovered/dragged, and respect `prefers-reduced-motion` and `0%` idle CPU budgets.

### Presence & Indicator Options (`R1` - `R7`)
- **R1. Glass Orb (`overlayOrbStyle: 'glass'` + Dictation HUD `'glass'`):**
  - Translucent refractive liquid-glass sphere rendered via hardware-accelerated Canvas/WebGL2 shader with specular highlight, internal caustic glow, voice-energy deformation, 1-ring (hold) vs 2-ring (hands-free lock) state, and customizable tint (`clear`, `violet`, `blue`, `mint`, `amber`, `pink`, `graphite`), size (`sm`/`md`/`lg`), and idle opacity (`35%`–`100%`).
  - Integrated into `OVERLAY_ORB_STYLES` and the 3-card `OverlayOrbPicker` (Bar mode only; `jakub` remains default) and governed by `createOrbLoopController` + `orbFrameBudget`.
- **R2. Caret Dot (`voiceActions.dictation.hudStyle: 'caret'`):**
  - Compact `16x16` aperture dot with 8 voice-reactive micro-dots rendered inside the existing click-through `dictation-hud` window (`relativeLevel: 4`).
  - Native caret rect discovery in `native/mac-helper/main.swift` (`kAXBoundsForRangeParameterizedAttribute` + Electron `AXManualAccessibility` unlock) and `resources/win-ax/metis-win-ax.ps1` (UIA `GetBoundingRectangles` + Win32 `GetGUIThreadInfo`), with 3-tier fallback (`caretRect` -> focused field bottom-right -> cursor/pill).
- **R3. Bottom Pill Upgrade (`voiceActions.dictation.hudStyle: 'pill'` + `hudPillLayout: 'glass' | 'compact' | 'minimal'`):**
  - Golden-ratio `34px` translucent Glass pill with 15-bar Gaussian waveform driven by Métis's 64ms RMS audio stream, engine mark morphing to dot-spinner during decode, live preview line, quick mic/language status, and draggable magnetic edge/center snapping above Dock/Taskbar.
- **R4. Screen Edge (`hudStyle: 'edge'` + optional `meetingEdgeDock`):**
  - Click-through audio-reactive glowing strip along bottom bezel or left edge (avoiding Coach right-edge ownership band).
  - Optional Meeting Screen Edge Dock pill showing recording dot, dual-speaker `me`/`them` colored 15-bar waveform, elapsed clock, and hover Pause/Bookmark/Stop without activating or stealing focus.
- **R5. Live Indicator Gallery & Multi-Display Pinning:**
  - Compact visual card picker in Settings > Speech (`Pill`, `Caret Dot`, `Screen Edge`, `Glass Orb`, `Bezel Slit`) with live animated previews (static under reduced motion) and optional display pinning (`hudDisplayId`).
- **R6. macOS Live Menu Bar Activity Glyph:**
  - Native animated micro-indicator inside the macOS menu bar item during active dictation or meeting capture without churning `NSStatusBarButton.image`.
- **R7. Caret Memory Whisper & Paste Recovery Hint:**
  - Subtle caret-side confirmation pill (`"heard -> written"` + 1-click Undo) when Métis's correction observer auto-learns a new word; non-activating `"Copied, press Cmd+V / Ctrl+V"` hint when direct insertion is blocked by Secure Input or an opaque app.

### Voice, Audio & Smart Writing Upgrades (`R8` - `R16`)
- **R8. Media Auto-Pause:** Opt-in toggle pausing Apple Music, Spotify, and browser media during dictation and resuming cleanly afterward.
- **R9. Audio Health Guard:** Real-time clipping (`>-1 dB`) and low-SNR (`<15 dB`) warnings in the dictation HUD plus macOS clamshell lid-close mic fallback detection.
- **R10. Rich Procedural Earcons:** Synthesized WebAudio cues in `hud-cues.ts` for Start, Stop, Hands-Free Lock (ascending C-major triad), Inserted/Done, Warning, and Voice Command with zero extra audio files.
- **R11. Smart Insertion Spacing & Mid-Sentence Case Repair:** Reads 2 characters around the caret before insertion to add clean spaces, fix mid-sentence capitalization, and restore terminal punctuation.
- **R12. Per-App Polish Levels:** Classifies frontmost app (`code`, `terminal`, `chat`, `email`, `docs`) with configurable polish (`verbatim`, `clean`, `polished`) and optional email sign-off, guarded by `verifyNoInvention`.
- **R13. Highlight-and-Speak Selection Transform:** Transforms currently selected text in any app via Voice Command with surrounding context awareness and deterministic fast paths.
- **R14. Spoken Smart Links & Voice Snippets:** Configurable spoken trigger phrases expanding into Markdown links or reusable snippets inside `dictation-cleanup.ts`.
- **R15. Dictation Crash Recovery & 1-Click Re-Transcribe:** Atomic active-capture marker quarantining interrupted audio clips for recovery on relaunch, plus 1-click re-transcription with another ASR engine/language.
- **R16. Personal Voice Insights Strip:** Compact personal productivity strip (today/7d/30d WPM, time saved vs 40-WPM typing baseline, top apps) wired into ExCom adoption ROI telemetry.

### Brand Polish
- **MantuLogo Tagline Fix:** Remove fixed `width: size` on the outer flex container in `MantuLogo.tsx` (keeping `width: size` on the mark clip box) and add `whitespace-nowrap` on the tagline so `"Audacious ideas, Delivered beyond"` stays centered on a single crisp line on `SignInWall`, `LicenseGate`, and `AboutTab`.
