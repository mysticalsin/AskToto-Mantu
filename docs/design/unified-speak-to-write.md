# Unified Speak to Write and Bar Controls

Status: Implemented

## Goal

Unify speech-to-text and dictation into a single user-facing feature ("Speak to write") so people have one clear flow: press a button (or hold their global shortcut), speak, and Métis writes for them using their chosen speech engine.

## Surface changes

1. **Settings > Speech & Audio (`AudioTab.tsx`, `DictationSection.tsx`, `dictation-section-model.ts`)**
   - Placed the **Speech engine** section (local Parakeet / Whisper / Apple Speech or managed Cloud Nova-3, plus spoken language) at the top of the tab.
   - Removed the separate `VoiceActionsSection` card from `AudioTab.tsx` (while keeping `VoiceActionsSection.tsx` intact on disk for standalone contract tests).
   - Updated the unified **Speak to write (Dictation)** card directly below **Speech engine** so the copy explains both entry points: clicking the Mic button in the Métis bar or holding the global shortcut anywhere.
   - The switch in that card governs the shortcut only, and its text says so. The Mic button in the Bar is always
     offered and records when it is pressed.
   - Gated the shortcut-clash warning in `DictationSection.tsx` on `voiceActions.enabled === true` so users do not see false conflicts against a disabled voice-actions chord.
   - A smart link (`SmartDictationPanel.tsx`) is saved only with a web or mail address; anything else gets a sentence under the fields and nothing is saved.

2. **Settings > Keyboard shortcuts (`Shortcuts.tsx`)**
   - Always displays the unified **Speak to write (Dictation)** hold shortcut row (`data-dictation-shortcut-row`), pointing to `Settings › Speech`.
   - Hides the redundant **Voice actions** row (`data-voice-shortcut-row`) unless `voiceActions.enabled === true`.

3. **Overlay Bar (`Bar.tsx`, `BarContainer.tsx`, `src/renderer/src/lib/bar-speak-to-write.ts`)**
   - Added a press-speak-write Mic button (`data-bar-speak-to-write`) in the Bar input row beside the ask input.
   - Clicking once captures mono microphone audio in the renderer (capped at 30 seconds) and switches the placeholder to `Listening... speak now, click mic to write`.
   - Clicking again (or reaching 30 seconds) immediately stops all `MediaStreamTrack`s and closes `AudioContext` so the OS microphone indicator never stays on, downsamples to 16 kHz mono, transcribes via `window.toto.parakeetFeed` (or `window.toto.appleSpeechFeed` when `asrEngine` is `apple`), appends the text via `appendSpokenText`, and focuses the input.
   - Added an optional `onReportIssue` toolbar control (`data-bar-report-issue`, `aria-label="Report issue"`) wired in `BarContainer.tsx` to `requestReporter('bug')` and opening `Settings > About`.
   - Centered the `ModePicker` popover horizontally under the Métis bar (`left: 50%`, `left-1/2 -translate-x-1/2`, `max-w-[calc(100%-16px)]`) instead of anchoring to the left Mode icon so every mode option remains centered and unclipped.

4. **Quick voice memo (History, `ConnectedQuickVoiceMemo.tsx`, `QuickVoiceMemoButton.tsx`)**
   - After Stop the button says "Transcribing…" with a spinner until the memo is saved, then "Voice memo saved".

## Design tokens and invariants

- Zero raw hex or RGB literals in TSX/CSS; all styles use existing semantic tokens from `tokens.css` and `ask-widget.css`.
- `src/preload/index.ts` is untouched and remains within its 799-line cap.
- `src/main/features/dictation/*` boundary invariants (G22) are untouched.
- No dynamic `import()` introduced in `src/main/`.
