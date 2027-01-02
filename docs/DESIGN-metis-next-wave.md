# DESIGN: Metis Next-Wave Voice, Context & Meeting Capabilities

## Principles
- **Simple and user-friendly first:** Zero sprawling menus or power-user walls of settings. Every capability uses progressive disclosure inside existing Metis surfaces (Settings tabs, Bar, Coach, Review, Dictation HUD).
- **100% reachable, zero dead code:** Every backend module has a real runtime caller and a visible, usable control in the UI (enforced by `FF-03` and live E2E verification).
- **120 FPS native smoothness:** Every new visual surface (Top Notch dictation HUD, Floating Scratchpad, Voice Memo capture, Daily Digest) uses GPU-composited transforms and native `requestAnimationFrame` with `dt`-scaled smoothing.
- **Enterprise-safe by default:**
  - Every new privileged IPC lives in `src/main/ipc/*-ipc.ts` and uses owner/auth checks.
  - Local MCP Server, Webhooks, and Phone Wi-Fi Companion are opt-in, loopback/LAN-scoped, bearer-token/PIN protected, and respect MDM locks.
  - Meeting Auto-Detection NEVER records silently; it always offers a consent prompt before starting Listen.
  - AX Active-Speaker + Hungarian assignment NEVER persists third-party voiceprints (GDPR compliant).
  - LLM dictation polish is guarded by a strict Fact Guard that rejects any mutation to numbers, currencies, emails, URLs, or proper nouns.
- **Architecture-gate compliant (`FF-01`..`FF-16`):**
  - All new files stay under 400 lines (`FF-04 <= 800`).
  - Zero sync `fs` calls in new `src/main/` code (`FF-05a`); use `node:fs/promises`.
  - Background timers live exclusively in `src/main/infra/scheduler/` (`FF-14`).
  - Process spawns live exclusively in `src/main/infra/process/` (`FF-10`).
  - Zero raw hex color literals in new renderer CSS/TSX (`check:colors`); use tokens from `tokens.css`.
  - Zero third-party competitor branding in Metis UI or code.

---

## Feature Architecture & User Experience Map

### Track A: Speech, Pre-Decode, HotMic, ITN, Fact-Guarded Polish & Top Notch HUD
1. **Speculative Pre-Decode + Continuous Hands-Free (HotMic):**
   - Wire `SpeculativeStreamCoordinator` in `src/main/features/dictation/dictation-runtime.ts` to decode live audio prefixes during hold (with SHA-256 prefix verification and fail-closed batch fallback) when `fastStreamingPreDecode` is enabled.
   - Add `continuousHotMic` mode (hands-free utterance endpointing on natural silence pause so users can dictate multiple sentences seamlessly without holding a key).
2. **Enhanced Deterministic ITN + Custom Spoken Rules + Vocabulary Boosting:**
   - Extend `src/shared/inverse-text-normalisation.ts` with deterministic fractions, ordinals, measurements, and user-defined spoken-to-written rules (`customSpokenRules`: e.g. `"q four"` -> `"Q4"`).
   - Wire `src/main/features/dictation/vocab-boost.ts` to score and repair domain terms from Brain entities + User Dictionary (phonetic + edit-distance + boundary guard) directly inside `dictation-pipeline.ts`.
3. **Optional Fact-Guarded LLM Dictation Polish:**
   - Add `src/main/features/dictation/fact-guarded-polish.ts`: optional fast-budget (`<= 1800ms`) AI cleanup pass for `polished` surface apps, validated by `verifyFactPreservation(original, polished)` which guarantees numbers, currencies, dates, URLs, emails, and proper nouns remain unchanged (falls back cleanly to deterministic output if any fact drifts or timeout hits).
4. **Optional Speech Model Entry (Cohere Transcribe 2 Nano 450M):**
   - Register the optional Apache-2.0 multilingual 450M GGUF catalog entry alongside Parakeet, Whisper, and Voxtral in `SpeechModelCatalog.tsx` with honest status and download wiring.
5. **10th Dictation Indicator: Top Notch (`notch`):**
   - Add `'notch'` to `DictationHudStyleSchema`, `dictation-hud-window.ts` geometry (top-center camera notch drop-down), `dictation-hud/main.ts` + `hud-shapes.css` (continuous squircle drop-down with live preview text and 120 FPS waveform), and `IndicatorGallery.tsx`.
- **UI Placement:** Settings -> Speech & Audio (`IndicatorGallery.tsx` + `SmartDictationPanel.tsx` + `SpeechModelCatalog.tsx`).

### Track B: Local MCP Server, Meeting Webhooks, Voice-to-CLI & Phone QR Companion
1. **Opt-In Local MCP Server & 1-Click AI Client Installer:**
   - `src/main/features/local-mcp/mcp-server.ts` + `mcp-client-installer.ts` + `src/main/ipc/local-mcp-ipc.ts`:
     - Auth-scoped, loopback-only (`127.0.0.1`) JSON-RPC MCP + REST endpoint with rotating bearer token exposing read-only Metis context (`search_meetings`, `get_meeting`, `list_dictations`, `list_memos`, `get_daily_digest`, `search_brain`, `get_person_brief`, `list_commitments`).
     - 1-click config writers (non-destructive merge, backup first) for Claude Code, Codex, Cursor, VS Code, Windsurf, Antigravity, Claude Desktop, and Gemini CLI.
     - The key is new at every start. Turning the server on writes it, and the address, into the entries Métis installed (no backup, nothing else changed). A program reads "Installed" only while the server runs and its entry holds that address and key; otherwise it reads "Install again". A press that fails names the file and the reason.
2. **HMAC-Signed Meeting Lifecycle Webhooks (Persistent Retry Outbox) & Voice Command Routing:**
   - `src/main/features/webhooks/meeting-webhooks.ts` + `voice-command-router.ts` + `src/main/ipc/webhooks-ipc.ts`:
     - Disk-backed retry outbox (`meeting.started`, `meeting.completed`, `meeting.recap_ready`) with HMAC-SHA256 `X-Metis-Signature`, exponential backoff (up to 6 retries), and a live "Test webhook" button.
     - Voice Command Router: route spoken commands (e.g. `"send to webhook..."`, `"ask claude code..."`) to configured webhooks or local AI CLIs with streaming response back into Metis Ask.
3. **Opt-In Phone Companion (Local Wi-Fi QR Capture):**
   - `src/main/features/phone-companion/lan-server.ts` + `src/main/ipc/phone-companion-ipc.ts`:
     - Serves a clean, single-page mobile web recorder/dictation UI over local Wi-Fi paired via a rotating 6-digit PIN + QR code (rendered as crisp inline SVG in Settings -> Connections). Text typed or dictated on the phone is saved in Metis Voice Memos, with zero cloud relay and zero iOS App Store friction. Nothing turns a recording from the page into text, so a recording without words is refused: the page says that nothing was saved.
- **UI Placement:** Settings -> Connections (`LocalToolsSection.tsx` with 3 clean collapsible cards: Local AI Tools / MCP, Automations & Webhooks, Phone Companion).

### Track C: Auto-Detect Calls & Smart Stop, Templates, Auto-Filing, Continuation, Scratchpad, Voice Memos & Daily Digest
1. **Opt-In OS-Level Meeting Detection & Smart Multi-Signal Auto-Stop:**
   - `src/main/features/meetings/meeting-detector.ts` + `meeting-auto-stop.ts` + scheduler poll in `src/main/infra/scheduler/meeting-detect-poll.ts` + `src/main/ipc/meeting-intelligence-ipc.ts`:
     - Evaluates active call apps/tabs (Teams, Zoom, Google Meet, Webex, Slack Huddle), active mic/camera state, and calendar context.
     - Emits a clean non-intrusive `"Call detected - Start Listen?"` prompt (never auto-records silently) and runs a 5-state Smart Auto-Stop evaluator (call ended, rejoin grace window, 15-min continuous silence failsafe).
2. **Custom Recap Templates & Smart Auto-Filing Rules:**
   - `src/main/features/meetings/recap-templates.ts` + `meeting-auto-filer.ts`:
     - 5 built-in templates (`Topics`, `1:1`, `SteerCo`, `RFP / Bid`, `Discovery`) + user-created custom templates with auto-match calendar keywords.
     - Deterministic auto-filing rules (`person > company > calendar series > title keyword` -> project/folder/tag).
3. **Seamless Meeting Continuation & Floating Meeting Scratchpad:**
   - `src/main/features/meetings/meeting-continuation.ts`: Re-open a completed/interrupted meeting and append new audio, transcript, and scratchpad bullets into the same meeting record.
   - `FloatingScratchpad` component inside Live Coach / Meeting panel + `Continue Recording` action button in `Review.tsx`.
4. **Quick Voice Memos & Daily Work Digest:**
   - `src/main/features/memos/voice-memo-store.ts` + `daily-digest.ts` + `src/main/ipc/memos-digest-ipc.ts`:
     - 1-click Quick Voice Memo button in the Ask Bar (`Bar.tsx`) and shortcut: captures a quick spoken note directly into Recall/Brain without needing a focused text field.
     - Daily Digest card/tab inside History (`HistoryView` / `RecallView`) grouping today's meetings, voice memos, and dictations chronologically with quick copy/summary.
     - A memo row has "Show all" and "Delete" (asks first, permanent). A folded list "Earlier memos" under the digest holds the memos of other days with the same two actions, 50 at a time ("Show more of N memos"): an imported dictation history can hold thousands.
- **UI Placement:** Settings -> Meetings (`MeetingsSmartSection.tsx`), Review (`Continue Recording` button), Coach (`Scratchpad` toggle), Bar (`Voice Memo` quick button), History/Recall (`Daily Digest` view).

### Track D: GDPR-Safe AX Active-Speaker + Hungarian Solver, Importers & Main-Process Reliability Guards
1. **Zero-Pixel AX Active-Speaker + Hungarian 1:1 Speaker Assignment:**
   - `src/main/features/speaker-attribution/hungarian-solver.ts` + `ax-active-speaker.ts`:
     - Globally optimal Hungarian assignment fusing active-speaker signals (Zoom, Teams, Meet, Slack accessibility trees), diarization clusters, and calendar attendee lists. Zero third-party voiceprints persisted.
2. **Switch Without Starting Over (Read-Only Importers):**
   - `src/main/features/import/external-history-importer.ts` + `src/main/ipc/external-import-ipc.ts`:
     - Read-only idempotent importers for Zoom local recordings folders, generic dictation SQLite archives (`flow.sqlite`), and audio/transcript folders into Metis Recall/History.
3. **System Reliability Guards (Zero UI Clutter):**
   - `src/main/infra/scheduler/main-stall-monitor.ts`: 500ms watchdog logging >1s and >5s main-thread stalls to diagnostics.
   - `src/main/lifecycle/power-transition.ts`: Generation-fenced sleep/wake coordinator wrapping `powerMonitor` suspend/resume to cleanly recover audio capture and dictation HUD.
   - `src/main/speech-cache-exclusion.ts`: Best-effort Time Machine exclusion (`com.apple.metadata:com_apple_backup_excludeItem`) on multi-GB local model cache directories.
- **UI Placement:** Settings -> Meetings (`ImportHistoryCard.tsx`), and automatic background wiring in `src/main/index.ts`.
