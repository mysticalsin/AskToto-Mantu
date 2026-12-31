import { detectLanguages } from '@shared/lang-id'

// ── Whisper 'auto' language probe (PROVEN FACT 2026-08-05, direct probe): transformers.js's whisper NEVER
// auto-detects on an un-pinned decode — it logs "No language specified - defaulting to English" and
// decodes ENGLISH regardless of what was actually spoken. So asrLanguage:'auto' needs a language-agnostic
// signal to pin off, exactly like the import path (main/whisper-import.ts) was just fixed to use: Parakeet
// takes no `language` option, so its output reflects what was actually said. Probe early/periodic 'them'
// or 'you' windows through window.toto.parakeetFeed (main-side, bundled on both platforms) alongside the
// whisper decode — fire-and-forget, never blocking — and once shared/lang-id.ts confidently identifies the
// audio, post the worker a 'pinLanguage' message (see whisper.worker.ts's block comment for the invariants
// that message latches: never un-pin once pinned; explicit settings languages are never probed at all).
export const PROBE_WINDOW_BUDGET = 5 // probe EVERY one of the opening windows this densely, then drop to PROBE_EVERY
export const PROBE_MIN_WORDS = 8 // a near-empty window ("Hello") can only mislead — wait for real substance
// 1B.2c — shouldProbeLanguageWindow already keeps probing forever past PROBE_WINDOW_BUDGET when no pin
// has landed (see its own block comment), but every one of those probes still had to clear PROBE_MIN_WORDS
// (8) — a meeting whose opening minute is entirely short utterances ("Sim.", "Tá bom.", "Oi, oi.") never
// produces a single qualifying window, so the FIRST pin could be delayed indefinitely even though the
// probe cadence itself never gave up. Once the opening budget is spent with no pin yet, lower the bar for
// that FIRST pin only (a shakier signal beats staying wrongly latched to English for the rest of the
// meeting) — see probeMinWords below. Once pinned, re-probes go back to the normal, stricter gate.
export const PROBE_MIN_WORDS_AGGRESSIVE = 5
export const PROBE_EVERY = 2 // once pinned, re-probe often enough to catch a mid-meeting / mid-sentence switch
export const SWITCH_AFTER = 2 // consecutive confirming re-probes required before actually re-pinning
/** A later tentative probe replaces the sticky guess only when it leads by at least this much on a 0–1 score. */
export const TENTATIVE_CONFIDENCE_MARGIN = 0.25

/**
 * Score for one probe reading. A strong monoglot window outruns a plain one by more than the replace
 * margin; a mixed window stays below both, and two equal readings do not move the sticky guess.
 */
export function confidenceForLanguageProbe(probe: { strong: boolean; mixed: boolean }): number {
  if (probe.mixed) return 0.4
  if (probe.strong) return 0.9
  return 0.55
}

/** True when `next` disagrees with the sticky tentative guess and is clearly more confident. */
export function shouldReplaceTentativeLanguage(
  current: { language: string; confidence: number },
  next: { language: string; confidence: number }
): boolean {
  if (next.language === current.language) return false
  if (!Number.isFinite(next.confidence) || !Number.isFinite(current.confidence)) return false
  return next.confidence >= current.confidence + TENTATIVE_CONFIDENCE_MARGIN
}

/** One confident probe unblocks the held window. A later message can replace it when its score clears the margin. */
export function tentativeLanguageMessage(
  language: string,
  probe: { strong: boolean; mixed: boolean }
): { type: 'pinLanguage'; language: string; tentative: true; confidence: number } {
  return {
    type: 'pinLanguage',
    language,
    tentative: true,
    confidence: confidenceForLanguageProbe(probe)
  }
}

export type SwitchRun = { lang: string; count: number; stray?: number; strayLang?: string }
export const MAX_STRAY_PROBES = 1 // misread detections a confirming run survives before it restarts

/**
 * Exported for unit testing — the pure probe cadence behind pump() (see PROBE_EVERY's block comment).
 * The un-pinned budget is an opening BURST, not a retirement: a meeting whose first windows are short
 * openers ("Oi", "Tudo bem?") burns all five of them on returns the PROBE_MIN_WORDS substance gate throws
 * away, and a probe that never landed must keep trying — an un-pinned whisper decode is hard-coded to
 * English by transformers.js, so "give up and stay auto" silently means "transcribe the rest of a
 * Portuguese meeting as English". Falling back to the PROBE_EVERY cadence (not every window) keeps the
 * steady-state probe load identical to the already-pinned case.
 */
export function shouldProbeLanguageWindow(windowIndex: number, pinned: boolean, suspectingSwitch = false): boolean {
  // A switch run is open (one window already disagreed with the pin): confirm on the very next window.
  if (pinned) return suspectingSwitch || windowIndex % PROBE_EVERY === 0
  return windowIndex <= PROBE_WINDOW_BUDGET || windowIndex % PROBE_EVERY === 0
}

/**
 * Exported for unit testing — the pure minimum-substance gate behind probeLanguageWindow (see
 * PROBE_MIN_WORDS_AGGRESSIVE's block comment above). Only the FIRST pin ever gets the lower bar: once
 * `pinned` is true this returns the normal, stricter PROBE_MIN_WORDS regardless of windowIndex, so a
 * genuine mid-meeting language switch still needs real substance to re-pin, exactly as before.
 */
export function probeMinWords(pinned: boolean, windowIndex: number): number {
  return !pinned && windowIndex > PROBE_WINDOW_BUDGET ? PROBE_MIN_WORDS_AGGRESSIVE : PROBE_MIN_WORDS
}

/**
 * Live language pin / re-pin confirmation (MQA-235 for live).
 *
 * Import already majority-votes before the first pin because window 0 is often a wrong-language
 * greeting. Live used to latch on the FIRST confident probe — an English "thanks for joining" on a
 * French call pinned English for the rest of the meeting. The INITIAL pin now needs the same
 * SWITCH_AFTER consecutive confirming detections as a mid-meeting switch.
 *
 * Returns the next switch-run state and whether the worker should be (re)pinned to `detected`.
 */
export function advanceLanguageProbe(args: {
  detected: string
  pinnedLang: string | null
  switchRun: SwitchRun | null
  switchAfter?: number
  /** Window itself contains the new language alongside another — counts as stronger switch evidence. */
  mixed?: boolean
}): {
  pinnedLang: string | null
  switchRun: SwitchRun | null
  shouldPin: boolean
} {
  const switchAfter = args.switchAfter ?? SWITCH_AFTER
  const pinned = args.pinnedLang
  // Mixed evidence can confirm a mid-meeting switch in one window. A single probe cannot: a pin
  // already held needs two consecutive readings, so a quoted foreign sentence does not flip it.
  const step = args.mixed && pinned !== null && args.detected !== pinned ? 2 : 1
  if (pinned !== null && args.detected === pinned) return { pinnedLang: pinned, switchRun: null, shouldPin: false }
  let run: SwitchRun
  if (args.switchRun && args.switchRun.lang === args.detected) {
    run = { lang: args.detected, count: args.switchRun.count + step }
  } else if (args.switchRun && args.switchRun.strayLang === args.detected) {
    // The same different language twice in a row: the audio really moved on, so it takes over the run.
    run = { lang: args.detected, count: step + 1 }
  } else if (args.switchRun && (args.switchRun.stray ?? 0) < MAX_STRAY_PROBES) {
    // A different language mid-run is most often a lang-id misread (Portuguese read as Galician). One stray
    // reading must not cancel a confirming run; a second one means the audio really moved on.
    return {
      pinnedLang: pinned,
      switchRun: { ...args.switchRun, stray: (args.switchRun.stray ?? 0) + 1, strayLang: args.detected },
      shouldPin: false
    }
  } else {
    run = { lang: args.detected, count: step }
  }
  if (run.count >= switchAfter) return { pinnedLang: args.detected, switchRun: null, shouldPin: true }
  return { pinnedLang: pinned, switchRun: run, shouldPin: false }
}

/**
 * Exported for unit testing — the pure staleness decision behind probeLanguageWindow's `.then` (see)
 * useListen below). A probe is a fire-and-forget IPC round trip with no timeout whose first call of a
 * session pays the multi-second sherpa model load (parakeetRelease frees it between meetings), so it can
 * still be in flight when the user stops and starts a new meeting. `live` alone cannot express that:
 * start() raises it again for the NEXT session, so a session-1 probe resolving inside session 2 passed
 * the guard and pinned session 2's freshly reset worker to session 1's language. The session epoch
 * stamped at dispatch is the identity that survives the round trip — the same primitive stop()'s drain
 * uses to refuse to clobber a session it no longer owns.
 */
export function probeResultIsStale(
  dispatchEpoch: number,
  currentEpoch: number,
  live: boolean,
  engine: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud',
  language: string
): boolean {
  return dispatchEpoch !== currentEpoch || !live || engine !== 'whisper' || language !== 'auto'
}

/** Resolve the effective decode language for Sherpa engines: stick to the confirmed session pin when Settings is auto. */
export function effectiveSherpaLanguage(asrLanguage: string | undefined | null, pinnedLang: string | null): string {
  const requested = asrLanguage ?? 'auto'
  return requested === 'auto' ? (pinnedLang ?? 'auto') : requested
}

/** Update the live recognizer status badge when an auto-mode session confirms a pinned language. */
export function recognizerStatusWithPin<
  S extends { engine: string; languageMode: string; language: string | null; requestedLanguage: string | null }
>(current: S | null, engine: string, pin: string, fallback: () => S): S {
  if (current?.engine !== engine) return fallback()
  // Both hear the language per window: a pin read from their text binds nothing.
  if (engine === 'parakeet' || engine === 'tinyasr')
    return { ...current, languageMode: 'engine-auto', language: null, requestedLanguage: null }
  return { ...current, languageMode: 'pinned', language: pin, requestedLanguage: null }
}

/**
 * Pure sticky-pin update from a decoded Sherpa / Parakeet window in `auto` mode.
 * Ignores partial windows, short utterances below `probeMinWords`, and mixed-window single-shot flips so
 * a French call with occasional English business terms stays locked on French.
 */
export function stepStickyDecodedLanguage(args: {
  text: string
  partial: boolean
  asrLanguage: string | undefined | null
  pinned: boolean
  pinnedLang: string | null
  windowCount: number
  switchRun: SwitchRun | null
}): {
  windowCount: number
  pinned: boolean
  pinnedLang: string | null
  switchRun: SwitchRun | null
  changed: boolean
} {
  if (args.partial || (args.asrLanguage ?? 'auto') !== 'auto') {
    return {
      windowCount: args.windowCount,
      pinned: args.pinned,
      pinnedLang: args.pinnedLang,
      switchRun: args.switchRun,
      changed: false
    }
  }
  const windowCount = args.windowCount + 1
  const words = args.text.trim().split(/\s+/).filter(Boolean).length
  if (words < probeMinWords(args.pinned, windowCount)) {
    return { windowCount, pinned: args.pinned, pinnedLang: args.pinnedLang, switchRun: args.switchRun, changed: false }
  }
  const found = detectLanguages(args.text)
  if (!found.primary) {
    return { windowCount, pinned: args.pinned, pinnedLang: args.pinnedLang, switchRun: args.switchRun, changed: false }
  }
  // MET-022: Keep MQA-235 two-window confirmation for initial pin (so a greeting never latches),
  // and require 3 consecutive windows before flipping AWAY from a confirmed pin so a noisy English
  // mic hallucination never breaks French capture on either channel.
  const switchAfter = args.pinned ? 3 : SWITCH_AFTER
  const next = advanceLanguageProbe({
    detected: found.primary,
    pinnedLang: args.pinned ? args.pinnedLang : null,
    switchRun: args.switchRun,
    switchAfter,
    mixed: false
  })
  if (next.shouldPin && next.pinnedLang) {
    return { windowCount, pinned: true, pinnedLang: next.pinnedLang, switchRun: next.switchRun, changed: true }
  }
  return {
    windowCount,
    pinned: args.pinned,
    pinnedLang: args.pinnedLang,
    switchRun: next.switchRun,
    changed: false
  }
}
