# Listen

**Area id**: `LISTEN` · **Status**: Draft · **Last updated**: 2026-11-28
**Code** (under `resources/metis/`): `src/renderer/src/lib/listen*.ts`, `src/renderer/src/lib/cloud-speech-consent.ts`,
`src/main/listening-state-ipc.ts`, `src/main/meeting-start-*.ts`, `src/main/capture-permissions/`, `src/main/cloud-stt/`,
`src/main/parakeet*.ts`, `src/main/whisper-asr-host.ts`, `src/main/apple-speech.ts`, `src/main/speaker-*.ts`,
`src/main/voice/`, `src/shared/voice/`, `src/main/features/{dictation,translation,suggestions,session-context}/`,
renderer `CloudSpeechConsent*.tsx`, `CommandListeningPill.tsx`; `docs/asr/QUALITY.md`
· **UI rules**: `resources/metis/DESIGN.md` (Chrome, Island Y, Copy)

## Purpose

Turn a live meeting (your microphone and the other side's system audio) into a live transcript on the device or through a
cloud speech service the user consented to, and act on it during the meeting: auto-answers, translation, voice commands,
and dictation into other apps.

## Who uses it

| Role | Can |
|---|---|
| Meeting attendee (signed in) | Start, pause, resume and stop Listen; pick audio source, engine and language; read the live transcript; get auto-answers and translations |
| Any signed-in user outside a meeting | Dictate into the focused field of another app; speak a voice command |
| Organisation admin (managed profile) | Force cloud-only speech, lock settings (managed keys), set the translation/model policy |

## Requirements

**Start, stop, pause**

- **LISTEN-FR-1**: The system MUST start Listen only for a signed-in user, from a real user activation in the main window
  (single-use start grant); a refused start MUST leave nothing listening and record a content-free `meeting.start` audit
  reason.
- **LISTEN-FR-2**: The system MUST show that recording is active (tray recording state) and block system sleep while
  listening, and clear both on Stop.
- **LISTEN-FR-3**: A Start clicked while a Stop is still draining MUST tell the user to wait, not re-enter Stop; a Start
  that leaves nothing listening and nothing visible MUST show a "try again" notice within a few seconds.
- **LISTEN-FR-4**: Pause MUST stop audio reaching transcription without releasing the capture tracks; Resume MUST
  continue the same meeting. A cloud session MUST finish its in-flight audio before Pause completes, or Listen stops with
  a message.
- **LISTEN-FR-5**: Stop MUST flush the remaining audio into the transcript before reporting drained, and MUST release the
  on-device speech and speaker helpers.
- **LISTEN-FR-6**: Listening MUST stop when the screen locks, the computer sleeps or sign-in ends, with a message naming
  the cause; the transcript MUST be saved unless sign-in ended.

**Audio capture**

- **LISTEN-FR-7**: The user MUST be able to capture microphone only, system audio only, or both (default both). Each side
  MUST be captured independently, so a system-audio failure never stops a working microphone.
- **LISTEN-FR-8** (macOS): System audio MUST be captured through a screen-capture stream and needs Screen Recording
  permission; when it is denied, held by another build or needs a relaunch, the app MUST say so instead of retrying.
- **LISTEN-FR-9** (Windows): System audio MUST be captured as loopback of the default output device; failure copy MUST
  point to the default output device, not to Screen Recording.
- **LISTEN-FR-10**: A start where no side came up MUST show a message classified by cause (microphone busy, no
  microphone, permission, per platform). A lost track mid-meeting (device change, sleep) MUST show a "reconnecting" note
  and recover automatically; a silent other side for 20 s MUST show a per-platform hint.

**Speech recognition**

- **LISTEN-FR-11**: On-device engines MUST be Parakeet (sherpa-onnx), Whisper, Cohere Transcribe 2 (sherpa-onnx), and
  Apple Speech (macOS only, opt-in). A fresh profile MUST default by hardware tier: ultra-low-end (2 cores or fewer, or
  4 GB RAM or less) Whisper, which runs as Whisper Base there; low-end (4 cores or fewer, or 8 GB or less) Cohere when
  the device meets Cohere's own floor (8 GB and 4 cores), otherwise Whisper; mid-range and high-end Parakeet. A single
  unknown reading never selects an engine by itself: a valid RAM or core reading that is already ultra-low selects
  Whisper, Cohere needs both readings, and otherwise Parakeet stays. An existing, explicit, managed or locked choice is
  kept. The hardware default's model is downloaded at first launch by post-install provisioning; a meeting started
  before it finishes waits for it with visible progress, as for a user who picked Cohere.
- **LISTEN-FR-12**: The packaged live Whisper model MUST be named accurately (Whisper base); the larger Whisper model
  applies to imports only and MUST never be presented as the live model.
- **LISTEN-FR-13**: Language MUST be auto-detected unless pinned; a first pin and a later switch each need the same
  number of confirming probes. Live captions MUST show provisional partials that are replaced when the turn ends.
- **LISTEN-FR-14**: When transcription falls behind, oldest audio MUST be dropped first (protecting each speaker's newest
  window) and the user MUST be told the transcript may have gaps. Loopback echo of the user's own speech MUST be dropped.

**Cloud speech**

- **LISTEN-FR-15**: Before any cloud speech capture the system MUST show a consent dialog naming the service and the
  tracks (microphone / system audio) and asking the user to confirm they may share other participants' speech; the
  consent covers that capture only and is refused if engine or source changed since.
- **LISTEN-FR-16**: When cloud speech is unavailable (offline, not enrolled, route not ready) and the on-device backup is
  ready, the meeting MUST start on-device with no cloud consent asked and a visible note; under a managed cloud-only
  profile it MUST never fall back to a local engine and MUST show an honest error.
- **LISTEN-FR-17**: Cloud provider credentials MUST stay in the main process; a dropped cloud track MUST show
  "reconnecting" per side and, once its retry budget is spent, that the side stopped. A language change during a cloud
  session applies at the next start, and the app MUST say so.
- **LISTEN-FR-18**: Each committed cloud-final line MUST be written to an encrypted local journal so a crash loses at
  most the line in flight.

**Speakers and session context**

- **LISTEN-FR-19**: The other side's turns MUST get stable session labels ("Speaker 1", "Speaker 2", …) on the device,
  unless speaker identification is turned off. Voiceprints MUST NOT persist beyond the meeting unless the user turned on
  Save voiceprints (default off).
- **LISTEN-FR-20**: A corrected or retracted transcript line MUST mark outputs that used it (answers, translations) as
  outdated.

**During the meeting**

- **LISTEN-FR-21**: With Auto-answer on (default) and a provider ready, a complete question or objection from the other
  side (EN, FR, PT-BR, ES) MUST draft an answer, at most once per cooldown (`suggestEverySec`, 5–120 s).
- **LISTEN-FR-22**: Live translation MUST be off by default (targets EN, FR, PT-BR, ES); each final line is translated
  once, a correction withdraws and retranslates, and the original transcript is never changed. Routing follows the
  organisation's signed model policy; a local-only organisation is never sent to the cloud.
- **LISTEN-FR-23**: Suggestions (G67) MUST only read sources the owner already granted (today's calendar, remembered
  preferences) and MUST never write through a connector.

**Outside the meeting**

- **LISTEN-FR-24**: Dictation (hold or double-tap the chord) MUST insert recognized text only into the field focused at
  start, only if it is still the same, editable, non-secure field; otherwise nothing is inserted and the draft is kept
  in an encrypted journal and offered once after a crash. Dictation MUST be refused while a meeting is recording and
  capped at 15 s per turn. (macOS: Accessibility; Windows: UI Automation, never the clipboard.)
- **LISTEN-FR-25**: Voice commands and the command speech panel MUST always recognize with the bundled Parakeet,
  whatever engine meetings use; actions run, ask for confirmation or are refused by reversibility.
- **LISTEN-FR-26**: Spoken replies are removed. An answer stays on screen. The app does not speak it and
  does not use system voices or a Windows speech synthesizer for assistant answers.
- **LISTEN-FR-27**: On a lean install the on-device speech model downloads at app launch, not at first use: once the
  bar is up and the backup is only waiting for its first attempt, it is asked to start now. While it downloads or is
  checked, the bar shows "Downloading AI models…" with the real percent (no percent until bytes are known), then
  "Checking AI models…"; nothing once ready, off, blocked or not a lean install.

**Audio fidelity on weak hardware**

- **LISTEN-FR-28**: The realtime resampler MUST band-limit with a windowed-sinc filter for every supported rate (8 to
  192 kHz), keep exact duration (one second in, one second out), allocate nothing per write and stay self-contained
  (its source is stringified into worklets).
- **LISTEN-FR-29**: Float32 to PCM16 conversion (capture worklet and spooling) MUST round to the nearest integer and
  clamp to the Int16 range.
- **LISTEN-FR-30**: On ultra-low-end devices the capture worklet MUST skip partial windows, so only the end-of-turn
  chunk is transcribed. Other tiers keep partial captions.

**Live transcript view**

- **LISTEN-FR-31**: The live transcript (Copilot panel and right-edge Reader) MUST show one paragraph per speaker turn:
  lines join while the speaker and name match, the pause is at most 8 s and the text is at most 360 characters, and
  a streaming partial MUST appear dimmed at the end of its speaker's paragraph, not as its own bubble. This is display
  only; the saved transcript is unchanged.
- **LISTEN-FR-32**: The Copilot transcript MUST follow new text only while scrolled to the end; scrolling up stops it
  and returning to the end resumes it. Opening the transcript jumps to the latest text.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| LISTEN-AC-1 | User is signed out | A Start request reaches main | Nothing changes state and a `not-authenticated` start audit is recorded | test `src/main/listening-state-ipc.test.ts` |
| LISTEN-AC-2 | A Stop is draining | User clicks Start | The app says to wait; no new start and no second Stop | test `src/renderer/src/lib/listen-toggle.test.ts` |
| LISTEN-AC-3 | Fresh profile | Settings are created | Engine follows the hardware tier: ultra-low-end (2 cores or fewer, or 4 GB or less) Whisper; low-end meeting Cohere's floor (8 GB and 4 cores) Cohere; other low-end Whisper; mid, high or unknown Parakeet | test `src/shared/asr-hardware-preference.test.ts` |
| LISTEN-AC-4 | Source "both", system audio fails | Listen starts | Listening continues on the microphone with a note naming the missing side | by hand |
| LISTEN-AC-5 | macOS, Screen Recording denied, source "system" | Listen starts | Message says to grant Screen Recording; on Windows it names the default output device instead | test `src/renderer/src/lib/listen-notes.test.ts` |
| LISTEN-AC-6 | Broker cloud speech healthy, online | User starts Listen | Consent dialog shows service and tracks; nothing captured until "Allow and start" | test `src/renderer/src/lib/cloud-speech-consent.test.ts` |
| LISTEN-AC-7 | Offline, on-device backup ready | User starts Listen | Meeting starts on-device, no consent dialog | test `src/renderer/src/lib/cloud-speech-consent.test.ts` |
| LISTEN-AC-8 | Managed cloud-only profile, cloud unavailable | User starts Listen | No local engine starts; an honest error is shown | test `src/renderer/src/lib/cloud-speech-consent.test.ts` |
| LISTEN-AC-9 | Listening | Screen locks | Listening stops with "stopped when your Mac/PC locked" and the transcript is saved | test `src/renderer/src/lib/listen-notes.test.ts` (copy); save by hand |
| LISTEN-AC-10 | Fresh install, speaker ID on | A meeting with a remote voice ends | Lines are labelled "Speaker 1"; no voiceprint file is written | test `src/main/speaker-id-off-switch.test.ts` |
| LISTEN-AC-11 | Translation target "off" | A final line arrives | No translation call is made | test `src/main/features/translation/translation-channel.test.ts` |
| LISTEN-AC-12 | Translation delivered for a line | The line is corrected | The old translation is withdrawn and the new revision translated | test `src/main/features/translation/translation-channel.test.ts` |
| LISTEN-AC-13 | A meeting is recording | User holds the dictation chord | Dictation fails with reason `meeting_recording`; no microphone opens | test `src/main/features/dictation/dictation-session.test.ts` |
| LISTEN-AC-14 | Focus moved to another field before insertion | Dictation finishes | Nothing is inserted; the draft is kept | test `src/main/features/dictation/dictation-session.test.ts` |
| LISTEN-AC-15 | Windows | Dictation inserts text | Insertion never pastes or touches the clipboard | test `src/main/features/dictation/dictation-insert-win.test.ts` |
| LISTEN-AC-17 | Auto-answer on, provider ready, listening | The other side asks a complete question | An answer card is drafted once within the cooldown | by hand |
| LISTEN-AC-18 | Listening, Pause pressed for over 20 s | User resumes | No false "not hearing the other side" note appears during the pause | by hand |
| LISTEN-AC-19 | Lean install, backup downloading 335 of 670 MB | The bar renders | It shows "Downloading AI models…" and 50% | test `src/renderer/src/lib/model-download-status.test.ts` |
| LISTEN-AC-20 | Backup verifying, ready, off or not applicable | The bar renders | "Checking AI models…" while verifying, nothing otherwise | test `src/renderer/src/lib/model-download-status.test.ts` |
| LISTEN-AC-21 | A 44.1 or 48 kHz capture | It is resampled to 16 kHz | Tones up to 6 kHz pass within 1 dB; tones at 9 kHz and above are down at least 40 dB | test `src/renderer/src/lib/pcm-format.test.ts` |
| LISTEN-AC-22 | An 8 kHz capture | It is upsampled to 16 kHz | Images above 4 kHz are down at least 30 dB | test `src/renderer/src/lib/pcm-format.test.ts` |
| LISTEN-AC-23 | Any rate from 8 to 192 kHz, 128-sample writes | One second of audio streams in | Exactly one second comes out; invalid input writes nothing; the class source is self-contained | test `src/renderer/src/lib/pcm-format.test.ts` |
| LISTEN-AC-24 | A Float32 sample | It is converted to PCM16 | It is rounded to nearest and clamped | test `src/renderer/src/lib/pcm-format.test.ts`, `src/renderer/src/lib/whisper-worklet-src.test.ts` |
| LISTEN-AC-25 | Ultra-low-end device, meeting running | The capture worklet fills windows | No partial window is posted; the final audio is delivered whole | test `src/renderer/src/lib/whisper-worklet-src.test.ts` |
| LISTEN-AC-26 | Any other tier | The capture worklet fills windows | Partial windows are posted as before | test `src/renderer/src/lib/whisper-worklet-src.test.ts` |
| LISTEN-AC-27 | Same speaker finishes three lines within 8 s, then a partial starts | The live transcript renders | One paragraph with the three lines joined by spaces and the partial dimmed at its end; a speaker or name change, a pause over 8 s or text over 360 characters starts a new paragraph | test `src/renderer/src/lib/transcript-paragraphs.test.ts`, `src/renderer/src/components/right-edge/RightEdgeReader.paragraphs.test.tsx` |
| LISTEN-AC-28 | A line is added to an existing paragraph | The Copilot transcript re-renders | The paragraph keeps one row and its key; unchanged paragraphs keep their props | test `src/renderer/src/components/SpeakerNameChoices.memo.test.tsx` |
| LISTEN-AC-29 | The Copilot transcript is scrolled more than 24 px above the end | New text arrives | The scroll position is left alone; within 24 px of the end it follows | test `src/renderer/src/lib/transcript-paragraphs.test.ts` (end check) |

## Out of scope

- Saving, recap, history, import and export of the meeting record (MEETINGS).
- Speech model download, offload and the speech pack (components / onboarding).
- Screen capture and screen OCR other than the screen stream that carries macOS system audio.
- The Ask pipeline itself and provider routing (only how Listen feeds it).

## Open questions

- **Decided 2026-11-12**: keep `asrEngine` and `asrQuality` as they are; fresh profiles pick the engine by RAM and packaged live Whisper is base.
- No automated check covers live bilingual capture or loopback quality on real hardware (QUALITY.md says import tests
  do not prove it).

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-11-28 | Spoken replies are removed; an answer stays on screen | — |
| 2026-12-16 | LISTEN-FR-28..30: band-limited resampler, PCM16 rounding, no partial windows on ultra-low-end | `004-low-end-windows-perf` |
