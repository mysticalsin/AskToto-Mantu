// Factory split out of useListen. Calls read the live host so async work sees the current session.
import type { TranscriptLine } from '@shared/ipc'
import { collapseRepeatedPhrase, isNonSpeechLine, repeatKey } from '@shared/transcript-filter'
import { dropForeignScript } from '@shared/foreign-script'
import { detectLanguage } from '@shared/lang-id'
import { isAnonymousSpeakerName, rewriteSpeakerVoice } from '@shared/speaker-screen-names'
import { canUpgradeSpeakerLabel, isSessionSpeakerLabel, isSpeakerSeparationNotice } from '@shared/speaker-names'
import { applyTranscriptPostPass } from '@shared/transcript-post-pass'
import { compileEntityCasingCandidates, applyEntityCasingCompiled } from './entity-casing'
import { transcriptToText } from './transcript'
import { evictOldest } from './bounded-map'
import {
  assembleSavedLines,
  journalCommittedLine,
  labelCommittedLine,
  LIVE_TRANSCRIPT_CAP,
  retractCommittedLine
} from './meeting-journal-seam'
import type { CloudSpeechEvent } from '@shared/cloud-speech'
import { cloudFinalLineFields } from './cloud-speech-listen'
import { applyTermCorrector, compileTermCorrector } from './asr-term-corrector'
import { classifyTurn } from './listen-question'
import {
  applyTranscriptSurface,
  isLoopbackBleed,
  lineContextFrom,
  polishCommittedLine,
  sameSpokenLine,
  textAfterBoundary,
  themEchoIsLive
} from '@shared/transcript-quality'
import { resolveLiveSpokenAttendeeBindings } from '@shared/live-speaker-clues'
import {
  bindVoiceRewrite,
  getLiveMeetingAttendees,
  getUserLockedVoices,
  mappedVoice,
  rememberVoice,
  resetVoiceMemory
} from './speaker-voice-memory'

/** Next line identity. A repeated millisecond stays unique and strictly after `last`. */
export function nextLineTimestamp(now: number, last: number): number {
  if (Number.isFinite(now) && now > last) return now
  return last + 1
}
/** Escapes regex metacharacters so a user-typed correction word can't corrupt the pattern. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
// Cross-line half of the repetition-loop guard (intra-line half = collapseRepeatedPhrase): a looping
// decoder returns the identical line for window after window; real speech repeats the same normalized
// line at most once. Two consecutive copies stay, the rest of the run is dropped.
const MAX_CONSECUTIVE_DUPES = 2
type Speaker = 'them' | 'you'
export function createListenTranscriptPipeline(getHost: () => Record<string, any>) {
  // Always start a fresh transcript pipeline with clean voice-to-name bindings so a new meeting
  // or remounted session can never inherit speaker names from a previous meeting.
  resetVoiceMemory()
  const setLines = (next: TranscriptLine[]): void => {
    getHost().setLines(next)
  }
  const cloudSttFinalizingRef = getHost().cloudSttFinalizingRef
  const cloudSegmentLinesRef = getHost().cloudSegmentLinesRef
  const liveNow = (...args: any[]): any => getHost().liveNow(...args)
  const sessionStartedAtRef = getHost().sessionStartedAtRef
  const onQRef = getHost().onQRef
  const linesRef = getHost().linesRef as { current: TranscriptLine[] }
  const provisionalRef = getHost().provisionalRef as { current: { t: number; speaker: Speaker } | null }
  const themRunRef = getHost().themRunRef
  const repeatRunRef = getHost().repeatRunRef
  const correctionsRef: { current: { re: RegExp; to: string }[] } = { current: [] }
  const termCorrectorRef = { current: compileTermCorrector() }
  const compiledCorrectionsForRef: { current: { from: string; to: string }[] | undefined } = {
    current: undefined
  }
  const entityCasingRef: { current: ReturnType<typeof compileEntityCasingCandidates> } = { current: [] }
  const compiledCasingForRef: { current: string[] | undefined } = { current: undefined }
  let durable: TranscriptLine[] = []
  let newestFinalT = Number.NEGATIVE_INFINITY
  const lastAppliedClues = new Map<string, string>()
  bindVoiceRewrite((from, to, byUser) => {
    const started = sessionStartedAtRef.current
    const apply = (list: TranscriptLine[]): TranscriptLine[] => rewriteSpeakerVoice(list, from, to, byUser)
    const nextDurable = apply(durable)
    if (nextDurable !== durable) {
      for (let i = 0; i < nextDurable.length; i++) {
        if (nextDurable[i] !== durable[i]) labelCommittedLine(started, nextDurable[i]!)
      }
      durable = nextDurable
    }
    const nextLines = apply(linesRef.current)
    if (nextLines !== linesRef.current) {
      linesRef.current = nextLines
      setLines(nextLines)
    }
  })
  const applySpokenAttendeeClues = (): void => {
    if (durable.length < 1) return
    const attendees = getLiveMeetingAttendees()
    if (attendees.length === 0) return
    const bindings = resolveLiveSpokenAttendeeBindings(durable, attendees, getUserLockedVoices())
    if (bindings.size === 0) return
    const correctFn =
      typeof window !== 'undefined'
        ? (window as unknown as { toto?: { correctSpeakerName?: (c: string, n: string) => Promise<boolean> } }).toto
            ?.correctSpeakerName
        : undefined
    for (const [cluster, attendeeName] of bindings) {
      if (lastAppliedClues.get(cluster) === attendeeName) continue
      lastAppliedClues.set(cluster, attendeeName)
      rememberVoice(cluster, attendeeName)
      if (typeof correctFn === 'function') void correctFn(cluster, attendeeName).catch(() => undefined)
    }
  }
  const rememberFinal = (line: TranscriptLine, replacedT: number | undefined): void => {
    if (replacedT !== undefined) {
      const idx = durable.findIndex((item) => item.t === replacedT)
      if (idx >= 0) durable.splice(idx, 1)
    }
    durable.push(line)
    if (line.t > newestFinalT) newestFinalT = line.t
  }
  const syncVocabulary = (
    corrections: { from: string; to: string }[] | undefined,
    entityNames: string[] | undefined
  ): void => {
    if (compiledCorrectionsForRef.current !== corrections) {
      compiledCorrectionsForRef.current = corrections
      correctionsRef.current = (corrections ?? [])
        .filter((c) => c.from.trim())
        .map((c) => ({ re: new RegExp(`\\b${escapeRegExp(c.from.trim())}\\b`, 'gi'), to: c.to }))
      termCorrectorRef.current = compileTermCorrector([...(entityNames ?? []), ...(corrections ?? []).map((c) => c.to)])
    }
    if (compiledCasingForRef.current !== entityNames) {
      compiledCasingForRef.current = entityNames
      entityCasingRef.current = compileEntityCasingCandidates(entityNames ?? [])
      termCorrectorRef.current = compileTermCorrector([...(entityNames ?? []), ...(corrections ?? []).map((c) => c.to)])
    }
  }

  // ASR quality (1B.2b) — shows a "…" placeholder for the speaker whose window pump() just dequeued and
  // started decoding, so the live transcript doesn't sit blank while a slow/backlogged model works
  // through the queue. `provisional: true` is the entire contract (see TranscriptLineSchema's own doc
  // comment): transcriptToText and save both filter it out. A worker crash clears every provisional line,
  // so a decode that never returns cannot count as content on Stop, New chat, Escape, or quit.
  const beginProvisional = (sp: Speaker): void => {
    // The placeholder may share Date.now() with a final. A later final bumps only when that t is still kept.
    const t = Date.now()
    provisionalRef.current = { t, speaker: sp }
    const line: TranscriptLine = { speaker: sp, text: '…', t, provisional: true }
    const next = [...linesRef.current, line]
    linesRef.current = next
    setLines(next)
  }
  // Removes the provisional bubble (if any is still showing) — called at every point a window's decode
  // has SETTLED, whether that produced a real line or not (silence, a dropped duplicate, a decode error),
  // so the placeholder never lingers once there is nothing left to wait for. A no-op when clear()/stop()
  // already wiped `lines` out from under it.
  const clearProvisional = (): void => {
    const p = provisionalRef.current
    if (!p) return
    provisionalRef.current = null
    const next = linesRef.current.filter((l) => !(l.provisional && l.t === p.t))
    if (next.length === linesRef.current.length) return
    linesRef.current = next
    setLines(next)
  }
  // Echo of an in-flight partial: drop every provisional line for that speaker, not only the "…" ref.
  const dropProvisionalSpeaker = (speaker: Speaker): void => {
    const next = linesRef.current.filter((line) => !(line.provisional && line.speaker === speaker))
    if (next.length === linesRef.current.length) return
    linesRef.current = next
    setLines(next)
  }
  // Speaker Intelligence (1C.2) — attaches a name resolved AFTER the line committed to its line (by the `t`
  // commitLine returned), here and in main's ledger. Upgrades placeholders; never overwrites a confirmed name.
  const attachSpeakerName = (t: number, name: string): void => {
    const spoken = mappedVoice(name) ?? name
    const target = linesRef.current.find((line) => line.t === t && line.speaker === 'them')
    const current = target?.nameState === 'corrected-by-user' ? undefined : target?.name
    if (current && isSessionSpeakerLabel(current) && !isAnonymousSpeakerName(spoken) && spoken !== current) {
      rememberVoice(current, spoken)
    }
    const patch = (list: TranscriptLine[]): TranscriptLine[] | null => {
      const idx = list.findIndex(
        (l) =>
          l.t === t && l.speaker === 'them' && l.nameState !== 'corrected-by-user' && canUpgradeSpeakerLabel(l.name)
      )
      if (idx < 0) return null
      const current = list[idx]?.name
      if (isSpeakerSeparationNotice(name) && current?.trim() && !isSpeakerSeparationNotice(current)) return null
      const next = list.slice()
      next[idx] = { ...next[idx], name: spoken }
      return next
    }
    const named = patch(durable)
    if (named) {
      durable = named
      const labeled = named.find((line) => line.t === t)
      if (labeled) labelCommittedLine(sessionStartedAtRef.current, labeled)
    }
    const next = patch(linesRef.current)
    if (!next) return
    linesRef.current = next
    setLines(next)
    applySpokenAttendeeClues()
  }
  // Operator echo through loopback: drop the line here and in main's ledger.
  const dropCommittedLine = (t: number): void => {
    retractCommittedLine(sessionStartedAtRef.current, t)
    durable = durable.filter((line) => line.t !== t)
    const next = linesRef.current.filter((line) => line.t !== t)
    linesRef.current = next
    setLines(next)
  }

  // Add a transcribed line + fire the auto-answer hook. Shared by the Whisper worker and Parakeet paths.
  // `name` is the optional Speaker Intelligence label (main-side voice embedding on THEM windows) — the
  // same additive field the Teams-VTT backfill writes. Returns the committed line's `t` (its identity for
  // attachSpeakerName above) so a caller can attach a name once it resolves later — null on every path that
  // did NOT commit a line (phantom text, a suppressed dupe run, a dead/stopped session), so a caller can
  // skip that follow-up work instead of resolving a name for a line that was never shown.
  const commitLine = (
    text: string,
    speaker: Speaker,
    name?: string,
    provisional?: boolean,
    options?: {
      segmentId?: string
      providerLanguage?: string
      preserveProviderText?: boolean
      speech?: Extract<CloudSpeechEvent, { type: 'segment' }>
    }
  ): number | null => {
    // Drop phantom/hallucinated lines + non-speech sound-event captions ("[BELL RINGS]", "(applause)",
    // "♪♪♪") before touching state — so they never display live, never reach the recap, never get saved.
    // Single chokepoint for both the Whisper worker and Parakeet paths.
    if (!options?.preserveProviderText && isNonSpeechLine(text)) return null
    // Collapse an intra-line decoder loop BEFORE corrections/casing so those run on the short form.
    const earlier = linesRef.current.filter((l) => !l.provisional).map((l) => l.text)
    let corrected = options?.preserveProviderText ? text : collapseRepeatedPhrase(dropForeignScript(text, earlier))
    if (!options?.preserveProviderText) {
      for (const { re, to } of correctionsRef.current) corrected = corrected.replace(re, to)
      corrected = applyTermCorrector(termCorrectorRef.current, corrected) // near-miss names, after user corrections
      // Entity-casing bias runs AFTER corrections so an explicit user correction always wins.
      if (entityCasingRef.current.length) corrected = applyEntityCasingCompiled(entityCasingRef.current, corrected)
      corrected = applyTranscriptPostPass(corrected)
      const spoken = corrected
      const ctx = lineContextFrom(linesRef.current, speaker || 'you')
      const prepared = textAfterBoundary(spoken, ctx)
      let polished = polishCommittedLine(spoken, linesRef.current, speaker || 'you', !!provisional)
      const themEcho =
        (speaker || 'you') === 'them' &&
        themEchoIsLive(ctx.otherAt) &&
        (isLoopbackBleed(ctx.other, spoken) || isLoopbackBleed(ctx.other, prepared.text))
      // A full copy of the previous line stays, so the head's two-copy repeat guard still counts it.
      // A live them echo stays empty even when it also repeats that speaker's previous line.
      if (!polished.trim() && sameSpokenLine(ctx.boundary, spoken) && !themEcho) {
        polished = applyTranscriptSurface(spoken, { continuation: false, addTerminal: !provisional })
      }
      // An echo final is empty, so the same-speaker partial would stay on screen.
      const sessionOpen = liveNow() || cloudSttFinalizingRef.current
      if (!polished.trim() && spoken.trim() && !provisional && sessionOpen && themEcho) {
        dropProvisionalSpeaker('them')
      }
      corrected = polished
    }
    // During a cloud provider's bounded graceful close, main may still deliver the protocol's final
    // transcript. Accept only that explicitly marked tail window; all other stopped-session results stay
    // rejected so an old worker cannot bleed into the next meeting.
    if (!corrected || (!liveNow() && !cloudSttFinalizingRef.current)) return null
    // Cross-line repetition-loop guard: same normalized line, same speaker, window after window.
    if (!options?.preserveProviderText) {
      const key = repeatKey(corrected)
      const run = repeatRunRef.current
      if (key && run.key === key && run.speaker === (speaker || 'you')) {
        run.count += 1
        if (run.count > MAX_CONSECUTIVE_DUPES) return null // keep counting so the whole run stays suppressed
      } else {
        repeatRunRef.current = { key, speaker: speaker || 'you', count: 1 }
      }
    }
    // Tag the line's spoken language (conservative: undefined unless confident) so mixed-language
    // meetings can render switch markers for the recap LLM and the saved transcript. Computed here —
    // the single chokepoint — so Parakeet and Apple Speech lines get tagged exactly like Whisper's.
    const lang = options?.preserveProviderText
      ? options.providerLanguage
      : (detectLanguage(corrected).lang ?? undefined)
    const spokenName = name ? (mappedVoice(name) ?? name) : undefined
    const existingSegmentAt = options?.segmentId ? cloudSegmentLinesRef.current.get(options.segmentId) : undefined
    // Two finals that both stay cannot share t. A placeholder or partial may still use Date.now().
    const freshT = provisional ? Date.now() : nextLineTimestamp(Date.now(), newestFinalT)
    const line: TranscriptLine = {
      speaker: speaker || 'you',
      text: corrected,
      t: existingSegmentAt ?? freshT,
      ...(spokenName ? { name: spokenName } : {}),
      ...(lang ? { lang } : {}),
      ...cloudFinalLineFields(options?.speech, corrected),
      ...(provisional ? { provisional: true } : {})
    }
    // A final window replaces any streaming partial from the same speaker; a newer partial replaces
    // the previous one so TTFC stays one live caption, not a stack of drafts.
    const withoutStale = linesRef.current.filter((l) => {
      if (existingSegmentAt !== undefined) return l.t !== existingSegmentAt
      if (options?.segmentId) return true
      return !(l.provisional && l.speaker === line.speaker)
    })
    const next = [...withoutStale, line]
    if (!provisional) rememberFinal(line, existingSegmentAt)
    const display = next.slice(-LIVE_TRANSCRIPT_CAP)
    linesRef.current = display
    setLines(display)
    if (options?.segmentId) {
      cloudSegmentLinesRef.current.set(options.segmentId, line.t)
      evictOldest(cloudSegmentLinesRef.current, 512)
    }
    journalCommittedLine(sessionStartedAtRef.current, line)
    // Coalesced 'them' turn: consume any classified trigger, but the answer card is questions-only.
    if (provisional) return line.t
    applySpokenAttendeeClues()
    if (line.speaker === 'them') {
      themRunRef.current = themRunRef.current ? `${themRunRef.current} ${line.text}` : line.text
      if (themRunRef.current.length > 600) themRunRef.current = themRunRef.current.slice(-600) // bound memory
      const trigger = classifyTurn(themRunRef.current)
      if (trigger) {
        themRunRef.current = ''
        if (trigger.kind === 'question') onQRef.current?.(line, trigger)
      }
    } else {
      themRunRef.current = ''
    }
    return line.t
  }

  /** One line in the saved meeting for what it does not have. A meeting with no spoken line saves nothing. */
  const appendNote = (text: string): void => {
    if (!durable.length) return
    const line: TranscriptLine = {
      speaker: 'unknown',
      name: 'Note',
      text,
      t: nextLineTimestamp(Date.now(), newestFinalT)
    }
    rememberFinal(line, undefined)
    linesRef.current = [...linesRef.current, line]
    setLines(linesRef.current)
  }

  const clear = (): void => {
    resetVoiceMemory()
    durable = []
    newestFinalT = Number.NEGATIVE_INFINITY
    lastAppliedClues.clear()
    const empty: TranscriptLine[] = []
    linesRef.current = empty
    setLines(empty)
    provisionalRef.current = null // wiping the transcript also drops any still-showing placeholder
    themRunRef.current = '' // wiping the transcript also drops any in-progress 'them' question turn
  }

  const text = (): string => transcriptToText(durable)
  const linesForSave = (): TranscriptLine[] => assembleSavedLines(linesRef.current, durable)
  const getLines = (): TranscriptLine[] => {
    const saved = linesForSave()
    const provisionals = linesRef.current.filter((line) => line.provisional === true)
    return provisionals.length ? [...saved, ...provisionals] : saved
  }
  const resetSessionState = (): void => {
    themRunRef.current = ''
    repeatRunRef.current = { key: '', speaker: '', count: 0 }
    provisionalRef.current = null
    cloudSegmentLinesRef.current.clear()
  }
  return {
    syncVocabulary,
    beginProvisional,
    clearProvisional,
    dropProvisionalSpeaker,
    attachSpeakerName,
    dropCommittedLine,
    commitLine,
    clear,
    text,
    getLines,
    appendNote,
    linesForSave,
    resetSessionState
  }
}
