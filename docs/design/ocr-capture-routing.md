# Screen Capture OCR-First Routing and Bar Prompt

Status: Implemented

## Summary

Screen capture (`Cmd+Shift+S` or the Capture screen toolbar button) reads the active display on device via native OCR and always returns a useful answer, even when CLI providers are usage-capped or no LLM provider is configured. The idle overlay input prompt is updated to `Ask anything to Métis!` to invite general and screen-grounded questions alike.

## Problem

1. When `claude-cli` and `codex-cli` were both parked on a usage cap in `cli-limits.json`, `pickFailover()` could still select another capped provider through `coolingResort`, and `attempt()` with `attempted.length === 0` returned `IPC.streamError` on a capped provider without attempting failover when `localAnswerFloorEligibleFor` was false.
2. `useAskController.askScreen()` gated on `requireProvider('vision')` before invoking `window.toto.capture()`, preventing on-device OCR from running when no LLM provider was configured.
3. The idle input placeholder (`Ask anything about your screen`) framed the bar too narrowly around screen-only asks.

## Design

### 1. Bar idle placeholder (`src/renderer/src/components/Bar.tsx`)

- Idle, non-listening, non-follow-up input placeholder reads `Ask anything to Métis!`.
- Live-meeting (`Ask anything about the meeting`) and follow-up placeholders remain unchanged.

### 2. Renderer screen capture reachability (`src/renderer/src/features/answer/useAskController.ts`)

- `askScreen()` allows capture to proceed when `settings?.screenAsk ?? true` is enabled even if `requireProvider('vision')` would otherwise return false.
- When `settings?.screenAsk` is `false`, the screen is not looked at on request: not by the Capture button or its shortcut, a quick action, Enter on an empty box, a retry or Go deeper, whichever AI is ready. The answer page says that screen access is off and that it is turned on in Settings, Privacy, or that the organization turned it off. A quick action that still has typed text or a meeting transcript answers from that.
- Main refuses the same way (`features/screen-observation`): no frame for a request or a hover while the switch is off, and a picture taken before is not sent. No question gets screen text either, not from an earlier capture (`followUp` forgets it) and not from the background reader (`applyAmbientScreenContext`). The screen capture check in Settings, a test the person starts, still runs.
- "Preload screen context (on-device)" is a switch of its own: the background reader keeps reading while `screenAsk` is off.

### 3. Usage-cap exclusion and healthy LLM failover (`src/main/index.ts`)

- `pickFailover()` excludes any non-local provider with a non-empty `cappedNotice(p, PROVIDERS[p].label)` inside `eligible(p)`, preventing `cliNext`, `fundedNext`, `healthy`, and `coolingResort` from routing to a usage-capped or quota-exhausted provider.
- In `attempt()`, when a first-attempt provider is capped (`isCapped`) and `allowCrossProviderFailover(req)` is true, routing immediately tries `failover(attempted.concat(provider), true)` before falling back to local or terminal error paths.
- For screen-grounded asks where the first-attempt provider is unconfigured, cross-provider failover is also attempted before falling back to formatted on-device OCR.

### 4. On-device OCR fallback (`src/main/features/screen-ocr/ocr-screen-summary.ts`)

- `formatOcrScreenFallback(ocrText, prompt)` cleans `screen-layout.ts` framing and coordinate tags, drops blank/duplicate lines and picture-region noise, promotes visible headings/titles, and formats key lines as concise Markdown beginning with `**On your screen (on-device OCR)**`.
- For custom user questions (anything other than empty, `Help me with what is on my screen.`, or `DEFAULT_SCREEN_PROMPT`), it appends a one-line prompt to connect an active AI model in Settings for follow-up analysis.
- In `IPC.askStart`, when `screenGrounded` is true (or `wantsScreenContext` with non-empty `req.screenContext` other than `NO_SCREEN_TEXT_MESSAGE`) and no healthy uncapped LLM can answer (`route.unavailable`, terminal `ineligible`, or terminal `failAttempt` with `!gotToken`), main streams the formatted OCR summary over `IPC.streamMeta` (`provider: 'local'`, `tier: 'base'`, `usedScreen: true`), `IPC.streamDelta`, and `IPC.streamDone` instead of emitting `IPC.streamError`.

## Invariants

- Pixels still never leave the device (`ocr-only`, `ocr-everywhere`, and `ocr-network` contracts hold).
- Pinned Dust agent requests (`allowCrossProviderFailover(req) === false`) never substitute cross-provider or OCR fallback output.
- Empty OCR reads still terminate via `settleScreenAsk(req) === 'empty'` with `NO_SCREEN_TEXT_MESSAGE`.
