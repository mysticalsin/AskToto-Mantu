import { defaultListenPreflight, isListenRightsNotice } from './lib/listen-preflight'
import { useRightsStart } from './lib/use-rights-start'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { deriveIslandAnswer, useAnswerContainer } from './features/answer/AnswerContainer'
import { useAskController } from './features/answer/useAskController'
import { useQuickActions } from './features/answer/useQuickActions'
import { RightEdgeAnswerSummary } from './components/RightEdgeSidecar'
import {
  RightEdgeReaderDetails,
  RightEdgeReaderTranscript,
  readerKindForView,
  rightEdgeDetailErrors,
  rightEdgeReaderTone
} from './components/right-edge/RightEdgeReader'
import { startDraftAutosave } from './lib/draft-autosave'
import { storedMeetingDurationMs } from '@shared/meeting-length'
import { installOnboardingAudioLockHooks, lockOnboardingAudio } from './lib/onboarding-music'
// Code-split views, their intent preloads and idle warm-ups: lib/lazy-views.ts. Every lazy surface loads
// through LazyPanel (ui/PanelLoading.tsx); a close plays its exit first (lib/surface-exit.ts).
import { AgendaView, BrainView, RecallView, Review, Settings } from './lib/lazy-views'
import { preloadView, useLazyViewWarmup, useViewIntentPreload } from './lib/lazy-views'
import type { CoachEdgeToolRequest } from './components/live-coach/CoachEdgePublisher'
import { installDecorativeMotionGate } from './lib/decorative-motion'
import { isOnboardingBoot } from './lib/onboarding-boot'
import { settleCompletedOnboardingCompositor } from './lib/idle-compositor'
import { useSurfaceExitView } from './lib/surface-exit'
import type { VisibilityToastState } from './components/VisibilityToast'
import { isExternalPreBriefOverlayHidden } from './components/ExternalPreBriefPopup'
import { MeetingOverlayPrompts } from './components/MeetingOverlayPrompts'
import type { ExternalPreBriefPayload } from '@shared/external-prebrief'
import { hiddenFromScreenShare } from '@shared/screen-share-visibility'
import { detectConsentObjection } from '@shared/recording-consent-notice'
import { useAppCoach } from './lib/live-coach/use-app-coach'
import { useAsk, useAutoResize, useSettings, useAuth, useQuietRelease, type AnswerState } from './state'
import { useLimitRecheckOnFocus } from './lib/limit-recheck'
import { useAirClickThrough } from './lib/air-click-through'
import { useWindowDrag } from './lib/window-drag'
import { noteCrashContext } from './lib/crash-context'
import { useTransitionView } from './lib/history-transition'
import { subscribeCoachPartition } from './lib/coach-partition'
import { NavigationGuardService, askReviewGuard, type NavigationGuardRequest } from './lib/navigation-guard'
import { createLatestGate } from './lib/latest-request'
import { useBrainEntityNames } from './lib/entity-names'
import { overlayShowsSettingsSheet } from '@shared/overlay-chrome'
import type { RendererView } from '@shared/renderer-view'
import { useListen, playListenChime } from './lib/listen'
import type { CloudSpeechConsentAcknowledgement } from './lib/cloud-speech-listen'
import { useCloudSpeechConsent } from './lib/cloud-speech-consent'
import { freshMeetingPauseClock, setMeetingPaused } from './lib/meeting-clock'
import { listenOperatorGateNotice, resolveListenEngine } from './lib/listen-startup-policy'
import { runListenToggle, useStartWatchdog } from './lib/listen-toggle'
import { listenGate, noticeIfBlocked } from './lib/action-outcome'
import { transcriptToText, recapPersistAction, type RecapPersistTarget } from './lib/transcript'
import { SAVE_RETRY_MAX_DELAY_MS, retrySave, useMeetingSaveRetry } from './features/review/useMeetingPersistence'
import { WriteupSpans } from './lib/writeup-spans'
import {
  OwnedOperationGate,
  RecapWriteCoordinator,
  beginOwnedMeetingExit,
  nextMeetingStart,
  persistRecapOnExit,
  recapFileIdentity,
  retireRecapWriteKeys
} from './lib/recap-write-coordinator'
import { type RetiringMeeting, retiringMeeting } from './lib/retiring-meeting'
import { IDLE_SESSION, advanceMeetingSession, canStop, drainAction, stopInProgress } from './lib/meeting-session'
import { QUIT_DRAIN_CAP_MS, askBeforeDroppingSpeech, drainWithCap, okToLeave } from './lib/quit-flush'
import { fetchSpotlightWinsFrom } from './lib/spotlight-wins'
import { classifiedLiveMode, savedRecapMode, useModesUsed } from './lib/modes-used'
import { useAppSoundCues } from './lib/app-sound-cues'
import { useAddKeyNudgeExpired } from './lib/add-key-nudge'
import { resolveReviewRecap } from './lib/review-recap'
import { engineFallbackPatch, useWebgpuFallbackNote } from './lib/asr-fallback-notes'
import { type UpdateReadyState } from './lib/update-ready'
import { DEFAULT_SHORTCUTS } from '@shared/ipc'
import { isSummaryOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  openedMeetingStillWanted,
  pastMeetingMarkers,
  reviewMarkerProps,
  withEditedRecap,
  withGeneratedRecap,
  type PastMeeting
} from './lib/past-meeting'
import type { TranscriptLine, ConversationMode, MetisCommandState } from '@shared/ipc'
import type { RecapStatus } from '@shared/recap-status'
import { isDustReady, isSpotlightRefReady } from '@shared/providers'
import { useInterventionGate } from './lib/use-intervention-wiring'
import { micSpeakerLabel } from '@shared/speaker-names'
import { useRevokedMeetingSave } from './lib/revoked-meeting-save'
import { initialSettingsTabFromLaunch, initialViewFromLaunch, type OpenTab } from './lib/app-launch'
import { afterMeetingCoachEnabled } from './lib/after-meeting-coach'
import { coldCallSummarySelected, reviewModeFor, useMeetingRunMode } from './lib/mode-summary-gate'
import { rendererOwnerKey, useRecoveredDraftCount } from './lib/recovered-draft-count'
import { DEMO } from './lib/app-demo'
import { bookMeetingsAsk, coldCallCoachingAsk, emailRecapAsk } from './lib/ask-context'
import { useOverlayChrome } from './features/bar/useOverlayChrome'
import { useGlobalHotkeys } from './features/bar/useGlobalHotkeys'
import { renderAppGate, useAppBootGates } from './features/bar/AppGates'
import { BarContainer } from './features/bar/BarContainer'

function recapWriteKey(ownerId: string, runId: string): string {
  return `${ownerId}\u0000${runId}`
}
type View = RendererView

// Character budget for the default meeting title below.
const TITLE_BUDGET = 50
// Default meeting title: first substantive quote (skipping 1-char ASR glitches like "W"), trimmed to a whole word.
const defaultMeetingTitle = (lines: TranscriptLine[], mode: ConversationMode): string => {
  const fallback = `${mode} meeting`
  const pick = (pred: (l: TranscriptLine) => boolean): string | undefined =>
    lines
      .find((l) => {
        const t = l.text?.trim() ?? ''
        return pred(l) && (t.match(/\p{L}/gu) ?? []).length >= 4 && t.split(/\s+/).filter(Boolean).length >= 2
      })
      ?.text?.trim()
  const quote = pick((l) => l.speaker === 'them') ?? pick(() => true)
  if (!quote) return fallback
  if (quote.length <= TITLE_BUDGET) return quote
  const cut = quote.slice(0, TITLE_BUDGET)
  const lastSpace = cut.lastIndexOf(' ')
  if (lastSpace < TITLE_BUDGET * 0.3) return fallback
  return `${cut.slice(0, lastSpace).trimEnd()}…`
}

// Would this saveMeetingNow call re-write a meeting some other save already owns? `savedId` is the live
// session's pinned meeting (savedRef, written only AFTER a save's IPC round trip resolves), `claimed` the
// ids a save has already taken synchronously. Without the second check the rescue paths — leaving Review
// with Escape, then starting the next session — all read savedRef as still-empty inside that window and
// each persist the same transcript again: duplicate .md, duplicate index row, duplicate brain ingest.
export function meetingSaveIsRedundant(
  lineCount: number,
  id: string,
  savedId: string,
  claimed: ReadonlySet<string>
): boolean {
  return lineCount === 0 || savedId === id || claimed.has(id)
}

// Errors cross the IPC boundary wrapped as "Error invoking remote method '<channel>': ..." — plumbing the
// user must never be shown. Shared by the save path below. Screen capture uses the same wrapper.
const IPC_INVOKE_WRAPPER = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/

// A failed transcript save used to show the raw rejection: the channel name, then an fs errno, then the
// .tmp path of the atomic write. Nothing in that names a cause the user can clear, and main's 'Not signed
// in.' throw arrived wearing the identical wrapper, so a dropped session and a locked file read the same.
// Translate the causes we can actually diagnose into the one action that fixes each; keep the OS's own
// words (minus the plumbing) for everything else, because a vaguer line would be less true, not kinder.
// Every branch ends at the Save chip, which is genuinely armed in this state (Review.tsx's disabled rule).
export function saveFailureReason(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err)).replace(IPC_INVOKE_WRAPPER, '')
  if (/not signed in/i.test(raw)) return "you're signed out. Sign in, then press Save."
  if (/\bENOSPC\b/.test(raw)) return 'the disk is full. Free up some space, then press Save.'
  if (/\bEPERM\b|\bEACCES\b/.test(raw))
    return "Métis isn't allowed to write to your meetings folder. Fix its permissions or pick another folder in Settings, then press Save."
  if (/\bEBUSY\b/.test(raw)) return 'another program is holding the file open. Close it, then press Save.'
  if (/\bENOENT\b/.test(raw)) return 'your meetings folder is missing. Pick a folder in Settings, then press Save.'
  return raw
}

export function App(): JSX.Element {
  const autoResizeRoot = useAutoResize() // callback ref — tracks the live root across view switches
  const rootElementRef = useRef<HTMLElement | null>(null)
  const setRoot = useCallback(
    (el: HTMLElement | null) => {
      rootElementRef.current = el
      autoResizeRoot(el)
    },
    [autoResizeRoot]
  )

  useAirClickThrough(rootElementRef)
  // Single window-drag instance for post-onboarding surfaces (loading strip, sign-in, bar/panel).
  // Exclusive onboarding must NOT spread this — click-hold cannot drag the stage off-screen.
  // noTouch keeps a Windows touchscreen scroll a scroll. The minimized ControlPill keeps its own
  // armOnControls instance; this one is withheld while minimized so only one instance is armed.
  const onWindowDragStart = useCallback(() => {
    const el = document.activeElement
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.blur()
  }, [])
  const windowDrag = useWindowDrag(onWindowDragStart, { noTouch: true })

  const {
    settings,
    bootError: settingsBootError,
    patch,
    saveKey,
    recoverEncryptedProfile,
    clearKey,
    testKey,
    refresh
  } = useSettings()
  const latestSettingsRef = useRef(settings)
  latestSettingsRef.current = settings
  const [commandState, setCommandState] = useState<MetisCommandState>({ proposalId: null })
  useEffect(() => window.toto.onMetisCommandState(setCommandState), [])
  const [externalPreBrief, setExternalPreBrief] = useState<ExternalPreBriefPayload | null>(null)
  useEffect(() => window.toto?.onExternalPreBrief?.(setExternalPreBrief) ?? (() => {}), [])
  // The live, user-rebindable Capture accelerator — Bar/Answer's tooltip must reflect an override or a
  // clear, not the shipped default, so this resolves it the same way Settings' Shortcuts panel does
  // (an explicit override, falling back to DEFAULT_SHORTCUTS) instead of a hardcoded literal. Declared
  // this early (not just above the JSX return) because the answerBody useMemo below also reads it.
  const captureAccel = settings?.shortcuts?.['capture'] ?? DEFAULT_SHORTCUTS.capture
  // IT-managed lock on contentProtection (Settings gates the same toggle with this) — Bar's Private-view
  // icon must go inert rather than silently no-op when clicked under a managed profile.
  const stealthLocked = settings?.managedKeys?.includes('contentProtection') ?? false
  const auth = useAuth() // Azure AD gate (only enforces when configured)
  const bootError = settingsBootError ?? auth.bootError

  // ── License enforcement master switch ──────────────────────────────────────────────────────────
  // OFF: the activation gate never renders, regardless of the stored `licenseGateEnabled` (even a locked
  // managed-config one is inert while this is off). The Settings license section is removed. Frozen
  // onboarding still has an optional license scene. Do not flip this constant alone.
  const LICENSE_ENFORCEMENT = false
  const licenseEnforced = LICENSE_ENFORCEMENT && settings?.licenseGateEnabled === true
  const { licenseGate, recheckLicenseGate, bootSlow } = useAppBootGates({
    licenseEnforced,
    settings,
    auth,
    bootError,
    refresh
  })

  const ask = useAsk() // answer view + recap
  const suggest = useAsk() // live copilot card
  // MQA-269 (retires the MQA-053/MQA-059 force-refetch that lived here): provider health no longer re-fetches
  // the instant a visible ask stops streaming (that turned a standing state into an event: a banner announcing a
  // silent failover). The snapshot refreshes on the next window focus; `Answered by X` keeps the record.
  const followup = useAsk() // Review screen's follow-up draft — must NOT reuse `ask`, which already holds the recap there
  // After-meeting coach (see maybeFireRecap): on when a cloud coach is configured, plus the manual
  // "Book meetings" draft built from its notes. Separate instances so neither clobbers the recap.
  const coaching = useAsk()
  const booking = useAsk()
  // Generates a recap for a SAVED meeting (an import just finished, or the retroactive "Generate recap"
  // button on a past meeting with none yet) — a separate instance so a background import can never
  // hijack whatever the user is currently looking at (ask.answer stays untouched).
  const recapGen = useAsk()
  // Instant suggestions (settings.instantSuggestions): a SHADOW suggest run pre-generated in the
  // background while a meeting is live, so clicking "What to say next" paints instantly instead of
  // waiting a full round trip. Its own instance — it must never clobber the visible copilot card.
  const speculative = useAsk()

  const onQuestionRef = useRef<NonNullable<Parameters<typeof useListen>[0]>>(() => {})
  // Canonical people/account names for the ASR entity-casing bias (see lib/entity-casing.ts). Fetched
  // below (on mount, after a meeting saves and when one starts); declared here so useListen can read it.
  const { names: entityNames, refresh: refreshEntityNames } = useBrainEntityNames()
  const listen = useListen(
    (l, trigger) => onQuestionRef.current(l, trigger),
    settings?.asrCorrections,
    // Persist a mid-session engine fallback to Settings (checkable after the fact) instead of a live banner.
    (reason) => void patch(engineFallbackPatch(reason, Date.now())),
    settings?.micDeviceId,
    settings?.asrEntityBias ? entityNames : undefined,
    // MQA-270 (B7): lets the whisper prewarm skip itself on parakeet/apple installs — see useListen.
    settings?.asrEngine,
    settings?.asrQuality ?? 'best',
    settings?.enterpriseLive,
    settings?.cloudSttProvider,
    settings?.profile?.name,
    settings?.brokerSpeech
  )
  useWebgpuFallbackNote(listen.qualityDegraded, patch)
  // Persist a mic-only stretch (system audio requested but not captured — Screen Recording off, loopback
  // failure) to Settings → Audio, same checkable-after-the-fact contract as asrLastFallbackAt. This is the
  // durable trace behind the live Bar-chip/pill state: a meeting can end (or the widget stay minimized)
  // without the user ever seeing the live cue, and the Settings note is what explains the one-sided
  // transcript afterwards. Ref-guarded per degraded stretch — a Dismiss in Settings mid-meeting must not
  // be immediately re-patched by the same still-true state (see useWebgpuFallbackNote).
  const micOnlyNotifiedRef = useRef(false)
  useEffect(() => {
    if (listen.captureDegraded?.side === 'them') {
      if (!micOnlyNotifiedRef.current) {
        micOnlyNotifiedRef.current = true
        void patch({ micOnlyFallbackAt: Date.now() })
      }
    } else {
      micOnlyNotifiedRef.current = false
    }
  }, [listen.captureDegraded, patch])

  const [input, setInput] = useState('')
  // Every view except the idle bar is a lazy chunk. A view switch in a click handler renders on React 18's
  // synchronous lane: a cold chunk would suspend DURING sync input and throw #426 (error boundary, seen on first
  // "Start listening"). Fix: view switches are transitions, so the old view stays up until the chunk mounts.
  // setView keeps a stable identity and records History transitions.
  const [view, setViewNow, setViewRaw] = useTransitionView(() =>
    DEMO === 'settings' ? 'settings' : initialViewFromLaunch()
  )
  // Leaving Review is recorded when requested: the exit animation and the transition delay the commit.
  const [setView, afterSurfaceExit] = useSurfaceExitView(view, setViewNow, undefined, (from, to) => {
    if (from === 'review' && to !== 'review') advanceMeetingSession(meetingSessionRef, 'leave')
  })
  // See crash-context.ts for why this runs in render rather than an effect.
  noteCrashContext({ view, listening: listen.listening })

  // Same #426 hazard as the view-switch fix above, for the Answer/Copilot chunks themselves: state.ts wraps
  // their first-mount setAnswer in startTransition (the fix); the idle warm-up only makes that first transition
  // resolve on the next tick. Settings/History load on intent, Review while a meeting is live.
  useLazyViewWarmup(listen.listening)
  useViewIntentPreload()
  // Resting orb + stealth breathe stay off while the window is hidden or idle (GPU idle loop).
  useEffect(() => installDecorativeMotionGate({ document, window }), [])

  const [collapsed, setCollapsed] = useState(false)
  const [minimized, setMinimized] = useState(false) // collapsed to the floating control mini-pill
  // Widen the minimized pill's window ONLY while the consent banner is actually on-screen (it auto-dismisses
  // after a few seconds, or stays for the whole session in require-indicator mode). Driven by the reminder's
  // own open state via onOpenChange, not by the raw `listening` flag — otherwise the pill stayed 500px wide
  // for the entire meeting.
  const [consentReminderOpen, setConsentReminderOpen] = useState(false)
  const [consentObjectionStopped, setConsentObjectionStopped] = useState(false)
  const objectionStopFiredRef = useRef(false)
  const [capturing, setCapturing] = useState(false)
  // Synchronous in-flight guard for askScreen(): capturing (state) only flips true via startTransition, so
  // two fast triggers (double-click / hotkey-plus-click) both read the OLD `capturing` and both start a
  // capture before the deferred state update ever commits (mirrors listen.ts's startToken pattern). Set in
  // askScreen before its first `await`, after the early returns the `finally` doesn't cover; cleared there.
  const capturingRef = useRef(false)
  const [captureError, setCaptureError] = useState<string | null>(null)
  // Set true after consecutive autosave failures during a live meeting (disk full / permissions) so the
  // user is warned before the final recap save can also fail — autosave is best-effort but a sustained
  // run of misses is a real data-loss risk that used to be swallowed entirely (.catch(() => {})).
  const [autosaveWarn, setAutosaveWarn] = useState(false)
  const autosaveFailsRef = useRef(0)
  // Raw capture timestamp for the "Seen Ns ago" trust chip — Bar's ScreenFreshnessChip owns the actual
  // 500ms tick/label formatting itself, so this only changes when a real new capture happens (it no
  // longer forces the whole App tree to re-render every half second while the chip is showing).
  const [screenCapturedAt, setScreenCapturedAt] = useState<number | null>(null)
  const [focusSignal, setFocusSignal] = useState(0)
  // A past meeting opened from History → shown read-only in Review (recap + transcript + Resume).
  const [pastMeeting, setPastMeeting] = useState<PastMeeting | null>(null)
  useEffect(() => subscribeCoachPartition(() => setPastMeeting(null)), [])
  // Opening a past meeting failed (recallRead ok:false). Every open path funnels through openPastMeeting.
  // Cleared at the start of every attempt so a stale banner never survives a later success.
  const [openMeetingError, setOpenMeetingError] = useState<string | null>(null)
  // PLAN.md P2.2b #2: set when startListen refused because this seat's Operator entitlements don't
  // include Listen (or Operator hasn't confirmed the seat yet, or the grace window lapsed).
  const [operatorGateNotice, setOperatorGateNotice] = useState<string | null>(null)
  const cloudConsentFlow = useCloudSpeechConsent(latestSettingsRef, setOperatorGateNotice)
  const rightsStart = useRightsStart(operatorGateNotice, setOperatorGateNotice)
  // The saved-meeting file an in-flight recapGen run will persist its result to — set by
  // generateSavedRecap, cleared once the persist-on-settle effect below has written (or given up on) it.
  const [recapGenTarget, setRecapGenTarget] = useState<RecapPersistTarget | null>(null)
  // Set when writing a generated recap back to its .md is REFUSED (recallUpdateRecap ok:false). Review
  // keeps showing the generated text (recapGenTarget stays set), but without this the refusal was
  // invisible and the user only discovered it on reopening the meeting, by which point it was gone.
  const [recapSaveError, setRecapSaveError] = useState<string | null>(null)
  const [settingsInitialTab, setSettingsInitialTab] = useState<OpenTab | undefined>(initialSettingsTabFromLaunch)
  const [settingsOpenSeq, setSettingsOpenSeq] = useState(0)
  const [coachToolReq, setCoachToolReq] = useState<CoachEdgeToolRequest | null>(null)
  const coachToolSeqRef = useRef(0)
  const clearCoachToolReq = useCallback(() => setCoachToolReq(null), [])
  const [settingsNotice, setSettingsNotice] = useState<string | undefined>(undefined)
  // Wave 2 failover chip: hide locally the instant the user dismisses, keyed by the event's `at` (a stale poll cannot re-show the same hop).
  const [failoverDismissedAt, setFailoverDismissedAt] = useState(0)
  useLimitRecheckOnFocus() // a parked provider is re-checked (zero-token) when the app regains focus after 5+ minutes

  const onboardingDoneAt = settings?.onboardingDoneAt ?? 0
  useEffect(() => {
    installOnboardingAudioLockHooks()
    if (settings?.onboardingDone) lockOnboardingAudio()
  }, [settings?.onboardingDone])
  useEffect(() => {
    settleCompletedOnboardingCompositor(document, settings?.onboardingDone === true, isOnboardingBoot(settings))
  }, [settings?.onboardingDone, isOnboardingBoot(settings)])
  const nudgeExpired = useAddKeyNudgeExpired(settings?.onboardingDone, onboardingDoneAt, patch)

  const mode: ConversationMode = settings?.mode ?? 'general'
  const meetingStartRef = useRef(0)
  const modesUsedFor = useModesUsed(mode, meetingStartRef)
  const interventionGate = useInterventionGate({
    lines: listen.lines,
    listening: listen.listening,
    meetingStartRef,
    signedIn: !!auth.status?.signedIn
  })
  const { coach, coachOn, snapshotRef: coachSnapshotRef } = useAppCoach(listen, settings, meetingStartRef)
  const meetingPauseRef = useRef(freshMeetingPauseClock())
  // Exact live-recap ownership: only a run id paired with this meeting start may turn the carried-over answer text into saved notes.
  const liveRecapTargetRef = useRef<RecapPersistTarget | null>(null)
  // One renderer-session coordinator for live retries and saved-meeting generations. It serializes only
  // writes to the SAME meeting file, allowing unrelated files to remain independent.
  const recapWriteCoordinatorRef = useRef(new RecapWriteCoordinator())
  // Completed/in-flight live run keys prevent duplicate exit/effect writes. Each owner is retired only
  // after its final rescue settles, so the set is bounded by the current meeting plus in-flight exits.
  const liveRecapWritesRef = useRef<Set<string>>(new Set())
  const persistLiveMeetingOnExitRef = useRef<
    ((snapshot: AnswerState | null, maxAttempts?: number, retiring?: RetiringMeeting) => Promise<void>) | null
  >(null)
  const newMeetingWaitRef = useRef(false)
  const savedRef = useRef('')
  // Explicit Disregard owns this meeting until reset completes; exit effects must not recreate its save.
  const discardedMeetingRef = useRef<string | null>(null)
  const deletedTranscriptForDiscardRef = useRef<{ ownerId: string; paths: string[] } | null>(null)
  // Claimed synchronously when Disregard starts so an already-scheduled save retry/effect cannot
  // recreate the transcript while native confirmation and durable draft cleanup are in flight.
  const discardPendingOwnerRef = useRef<string | null>(null)
  const [discardPendingOwner, setDiscardPendingOwner] = useState<string | null>(null)
  const meetingSaveGateRef = useRef(new OwnedOperationGate())
  const savingPromiseRef = useRef<Promise<string | null> | null>(null)
  const saveRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const meetingSaveRetry = useMeetingSaveRetry()
  const claimedSavesRef = useRef<Set<string>>(new Set())
  const [savedPath, setSavedPath] = useState<string | null>(null)
  // M2-0430: content-free Stop -> transcript saved / first recap token / recap done spans, audited by main.
  const writeupSpansRef = useRef(new WriteupSpans((report) => void window.toto.reportWriteupSpan(report)))
  const recapBaselineRef = useRef<{ runId: string; text: string } | null>(null)
  useEffect(() => refreshEntityNames(), [savedPath, refreshEntityNames])
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveAttempts, setSaveAttempts] = useState(0)
  // Set only when the auto-save ladder stops, so the banner does not say Retrying after the last attempt.
  const [saveGaveUp, setSaveGaveUp] = useState(false)
  const MAX_SAVE_RETRIES = 5
  const [updateReady, setUpdateReady] = useState<UpdateReadyState>({ open: false })
  const [newMeetingToast, setNewMeetingToast] = useState(false)
  const ownerKey = rendererOwnerKey(auth.status, settings)
  const [recoveredDraftCount, setRecoveredDraftCount] = useRecoveredDraftCount(ownerKey)
  const [visibilityToast, setVisibilityToast] = useState<VisibilityToastState>(null)

  // Where the meeting on screen is between Start and leaving its Review; see lib/meeting-session.
  const meetingSessionRef = useRef(IDLE_SESSION)
  const meetingRunMode = useMeetingRunMode(mode, meetingSessionRef.current.phase === 'live')
  // Mirrors Review's own recapDirty (an in-progress, unsaved recap edit) so the global Escape handler can
  // gate on the same check Review's in-panel exits (Resume / New meeting / Recent meetings) already use —
  // Escape used to be the only exit that could silently discard an edit, since its sole guard was
  // activeElement being an INPUT/TEXTAREA, which misses focus sitting on the Save/Cancel buttons or
  // elsewhere. Kept in sync by Review via the onReviewDirtyChange callback below.
  const reviewDirtyRef = useRef<{ dirty: boolean; save?: () => Promise<boolean> }>({ dirty: false })
  const onReviewDirtyChange = useCallback((dirty: boolean, save?: () => Promise<boolean>): void => {
    reviewDirtyRef.current = { dirty, save }
  }, [])
  // Mirrors `view` for guardReviewNav via a ref so the helper keeps a STABLE identity: several callers are
  // memoized with near-empty deps for React.memo(Bar) (see "Stabilized Bar callbacks" below).
  const viewRef = useRef(view)
  viewRef.current = view
  const navigationGuardRef = useRef<NavigationGuardService | null>(null)
  if (!navigationGuardRef.current) navigationGuardRef.current = new NavigationGuardService()
  const navigationGuard = navigationGuardRef.current
  const [navigationGuardRequest, setNavigationGuardRequest] = useState<NavigationGuardRequest | null>(() =>
    navigationGuard.current()
  )
  useEffect(
    () => navigationGuard.subscribe(() => setNavigationGuardRequest(navigationGuard.current())),
    [navigationGuard]
  )

  // Shared guard for every view-switch path that could silently discard an unsaved recap edit on Review
  // (see reviewDirtyRef). Only asks when Review is open AND dirty.
  // `startsMeeting`: the choice leads straight into a new meeting, so the sheet's Save and Discard buttons
  // mint the meeting-start activation (the click on the Bar's record button may be older than its 5 s grant).
  const confirmReviewNavigation = useCallback(
    async (startsMeeting = false): Promise<boolean> => {
      if (viewRef.current !== 'review' || !reviewDirtyRef.current.dirty) return true
      const outcome = await askReviewGuard(navigationGuard, startsMeeting, () => reviewDirtyRef.current.save)
      if (outcome.notice) setOperatorGateNotice(outcome.notice) // the Save outlived the start grant
      return outcome.proceed
    },
    [navigationGuard]
  )
  const guardReviewNav = useCallback(
    (proceed: () => void, startsMeeting = false): void => {
      void (async () => {
        if (!(await confirmReviewNavigation(startsMeeting))) return
        proceed()
      })()
    },
    [confirmReviewNavigation]
  )
  const approveReviewNav = useCallback(
    async (): Promise<boolean> => confirmReviewNavigation(),
    [confirmReviewNavigation]
  )
  const {
    rightEdge,
    rightEdgePresentation,
    rightEdgeDismissalLockRef,
    overlayLayout,
    rightEdgeReaderKind,
    rightEdgeReaderScroll,
    rightEdgeCopy,
    overlayOrbStyle,
    canMinimize,
    showBarOrb,
    overlayIdle,
    overlaySpring,
    setOverlaySpring,
    circleRestSpring,
    setCircleRestSpring,
    overlayPeeked,
    overlaySurfaceRevealed,
    rightEdgeReaderShown,
    overlayRevealedRef,
    revealOverlay,
    revealForVoiceAsk,
    onOverlayPointerEnter,
    onOverlayPointerLeave,
    parkCurrentOverlayAfterHide,
    closeRightEdgeDock,
    hideRightEdgeReader,
    openRightEdgeReader,
    leaveRightEdgeReader,
    dispatchAutoHide,
    setRightEdgeReaderRequest,
    setRightEdgeDockDismissed,
    commitCircleRestMinimize,
    unminimize,
    onBarHistory,
    openSettingsDefault,
    onBarSettings,
    onBarMinimize,
    onToggleStealth,
    onTogglePanel
  } = useOverlayChrome({
    settings,
    commandState,
    view,
    setView,
    setViewNow,
    setViewRaw,
    afterSurfaceExit,
    minimized,
    setMinimized,
    collapsed,
    setCollapsed,
    capturing,
    input,
    updateReady,
    newMeetingToast,
    consentReminderOpen,
    visibilityToast,
    openMeetingError,
    operatorGateNotice,
    rootElementRef,
    patch,
    setVisibilityToast,
    setSettingsInitialTab,
    setSettingsNotice,
    confirmReviewNavigation,
    guardReviewNav
  })
  navigationGuard.setReveal(() => {
    revealOverlay()
    setCollapsed(false)
  })
  // True when the live Review's recap was intentionally skipped (no AI provider), not left to fail: see maybeFireRecap.
  const [recapSkipped, setRecapSkipped] = useState(false)
  // Ephemeral per-meeting live-transcript visibility, deliberately NOT settings.showLiveTranscript (the saved
  // default): seeded from it at each meeting start (see startListen) and never written back to disk.
  const [transcriptShown, setTranscriptShown] = useState(false)

  // Drives the overlay's glass-background alpha (Settings → Personalize → Appearance). A single CSS
  // variable multiplies every --glass-* alpha channel (see styles.css) — default 1 reproduces today's
  // exact look untouched.
  useEffect(() => {
    document.documentElement.style.setProperty('--overlay-opacity-scale', String(settings?.overlayOpacity ?? 1))
  }, [settings?.overlayOpacity])

  // Keep live transcript access separate from the listening/mode lifecycle so speech never resets its timer.
  const autosaveLinesRef = useRef(listen.getLines())
  autosaveLinesRef.current = listen.getLines()
  useEffect(() => {
    if (!listen.listening) return
    return startDraftAutosave({
      mode: meetingRunMode(),
      getLines: () => autosaveLinesRef.current,
      getStartedAt: () => meetingStartRef.current,
      title: defaultMeetingTitle,
      save: window.toto.saveDraftTranscript,
      failures: autosaveFailsRef,
      warn: setAutosaveWarn
    })
  }, [listen.listening, mode])

  // Gates whether the "Seen Ns ago" screen-freshness chip shows at all — screenCapturedAt itself is
  // never cleared between asks, so gating on it alone would keep showing a stale chip long after the
  // current answer/suggestion stopped being screen-grounded. The actual ticking/label formatting now
  // lives in Bar's ScreenFreshnessChip (own 500ms interval), not here.
  const showingScreenChip = view === 'copilot' ? !!suggest.answer?.usedScreen : !!ask.answer?.usedScreen

  const manualSave = useCallback(async (): Promise<void> => {
    const a = ask.answer
    if (a?.streaming || !listen.lines.length) return
    const startedAt = meetingStartRef.current
    const id = String(startedAt)
    if (discardPendingOwnerRef.current === id || discardedMeetingRef.current === id) return
    const lines = [...listen.getLines()]
    const action = recapPersistAction(a, liveRecapTargetRef.current, id)
    // Same redundancy + in-flight guards as the auto-save effect — without them a double-click (or a
    // Save tapped while autosave is mid-IPC) writes the meeting twice under two paths.
    if (meetingSaveIsRedundant(listen.lines.length, id, savedRef.current, claimedSavesRef.current)) return
    if (meetingSaveGateRef.current.isActive(id)) return
    const title = defaultMeetingTitle(lines, meetingRunMode())
    const outcomePromise = meetingSaveGateRef.current.run(
      id,
      () => String(meetingStartRef.current),
      async () => {
        claimedSavesRef.current.add(id)
        return window.toto.saveTranscript({
          title,
          mode: meetingRunMode(),
          modesUsed: modesUsedFor(startedAt),
          startedAt,
          durationMs: storedMeetingDurationMs(startedAt, lines, Date.now()),
          lines,
          recap: action?.text ?? '',
          ...(action ? { recapStatus: action.recapStatus } : {})
        })
      }
    )
    // Exit/New Meeting joins this exact file instead of racing a second blank transcript save against the
    // manual write. Durable bookkeeping runs in the path projection before an awaiting rescue resumes.
    savingPromiseRef.current = outcomePromise.then((outcome) => {
      if ('error' in outcome) {
        claimedSavesRef.current.delete(id)
        return null
      }
      if ('value' in outcome) {
        if (action) liveRecapWritesRef.current.add(recapWriteKey(action.ownerId, action.runId))
        return outcome.value.path
      }
      return null
    })
    const outcome = await outcomePromise
    if (outcome.status === 'busy') return
    if ('error' in outcome) {
      claimedSavesRef.current.delete(id)
      if (outcome.status === 'current') setSaveError(saveFailureReason(outcome.error))
      return
    }
    if (action) liveRecapWritesRef.current.add(recapWriteKey(action.ownerId, action.runId))
    if (outcome.status === 'stale') return
    const r = outcome.value
    savedRef.current = id
    setSavedPath(r.path)
    setSaveError(null)
    setSaveAttempts(0)
    setSaveGaveUp(false)
  }, [ask.answer, listen.lines, listen.getLines, meetingRunMode])

  // auto-save the meeting to the OneDrive folder once the review notes finish.
  // Depend on primitives, not the answer object, so stream deltas don't re-trigger the effect.
  const answerStreaming = ask.answer?.streaming ?? false
  const answerText = ask.answer?.text ?? ''
  const answerError = ask.answer?.error ?? null
  const answerId = ask.answer?.id ?? ''
  const answerCompletion = ask.answer?.completion
  // savingPromiseRef lets discardMeeting await the in-flight autosave; startListen clears it per meeting.
  useEffect(() => {
    if (view !== 'review') return
    if (!listen.lines.length) return
    const id = String(meetingStartRef.current)
    if (discardPendingOwnerRef.current === id || discardedMeetingRef.current === id) return
    const action = recapPersistAction(
      answerId
        ? {
            id: answerId,
            text: answerText,
            streaming: answerStreaming,
            error: answerError,
            completion: answerCompletion
          }
        : null,
      liveRecapTargetRef.current ? { ...liveRecapTargetRef.current, file: savedPath } : null,
      id
    )
    if (!action) return
    const actionKey = recapWriteKey(action.ownerId, action.runId)
    if (liveRecapWritesRef.current.has(actionKey)) return

    // A retry after the initial transcript save updates that exact file. Per-file ordering ensures an older
    // write cannot land after the retry, while the run/owner checks keep stale completions out of the UI.
    if (action.file) {
      liveRecapWritesRef.current.add(actionKey)
      void recapWriteCoordinatorRef.current
        .write(action.file, action.runId, () =>
          window.toto.recallUpdateRecap(action.file!, action.text, action.recapStatus)
        )
        .then((outcome) => {
          if (outcome.status === 'superseded') return
          if ('error' in outcome || !outcome.value.ok) liveRecapWritesRef.current.delete(actionKey)
          const current = liveRecapTargetRef.current
          if (!current || current.ownerId !== id || current.runId !== action.runId) return
          if ('error' in outcome) {
            setRecapSaveError(
              outcome.error instanceof Error ? outcome.error.message : 'Could not save the generated summary.'
            )
          } else if (!outcome.value.ok) {
            setRecapSaveError(outcome.value.error || 'Could not save the generated summary.')
          } else {
            setRecapSaveError(null)
          }
        })
      return
    }
    // M2-0430: the transcript-first save (maybeFireRecap) may still be in flight when the recap ends. Its
    // claim holds this create back; when it lands, savedPath re-runs this effect and the recap updates that
    // file instead of writing a second one. A definitive failure releases the claim so this save can run.
    if (savedRef.current === id || meetingSaveGateRef.current.isActive(id) || claimedSavesRef.current.has(id)) return

    const startedAt = meetingStartRef.current
    const lines = [...listen.getLines()]
    const title = defaultMeetingTitle(lines, meetingRunMode())

    const doSave = async (): Promise<string | null> => {
      // Acquire the in-flight lock only when the save actually starts — never at effect time. On the
      // retry branch the real save is deferred behind a backoff timer; if that timer is cancelled
      // (view change / reset) before it fires, a lock taken early would never release and would wedge
      // auto-save dead for the rest of the session.
      if (
        String(meetingStartRef.current) !== id ||
        discardPendingOwnerRef.current === id ||
        discardedMeetingRef.current === id
      )
        return null
      const outcome = await meetingSaveGateRef.current.run(
        id,
        () => String(meetingStartRef.current),
        async () => {
          claimedSavesRef.current.add(id)
          return window.toto.saveTranscript({
            title,
            mode: meetingRunMode(),
            modesUsed: modesUsedFor(startedAt),
            startedAt,
            durationMs: storedMeetingDurationMs(startedAt, lines, Date.now()),
            lines,
            recap: action.text,
            recapStatus: action.recapStatus
          })
        }
      )
      if (outcome.status === 'busy') return null
      if ('error' in outcome) {
        claimedSavesRef.current.delete(id)
        if (outcome.status === 'current') {
          setSaveError(saveFailureReason(outcome.error))
          if (saveAttempts < MAX_SAVE_RETRIES) {
            setSaveAttempts((c) => c + 1)
          } else {
            // Last rung: saveAttempts is this effect's only re-trigger, so leaving it alone here is what
            // ends the ladder. Say so — the screen used to keep claiming "Retrying…" from here on.
            setSaveGaveUp(true)
          }
        }
        return null
      }
      liveRecapWritesRef.current.add(actionKey)
      if (outcome.status === 'stale') return outcome.value.path
      const r = outcome.value
      savedRef.current = id // pin only on success → failure can retry
      setSavedPath(r.path)
      setSaveError(null)
      setSaveAttempts(0)
      setSaveGaveUp(false)
      return r.path
    }

    if (saveAttempts === 0) {
      savingPromiseRef.current = doSave()
    } else {
      const delay = Math.min(1000 * 2 ** (saveAttempts - 1), 30000)
      let detach: (() => void) | undefined
      const t = setTimeout(() => {
        detach?.()
        savingPromiseRef.current = doSave()
      }, delay)
      saveRetryTimerRef.current = t
      const release = (): void => {
        if (saveRetryTimerRef.current !== t) return
        saveRetryTimerRef.current = null
        clearTimeout(t)
      }
      detach = typeof meetingSaveRetry !== 'undefined' ? (meetingSaveRetry?.armTimer(t, release) ?? release) : release
      return () => detach?.()
    }
  }, [
    view,
    answerId,
    answerStreaming,
    answerText,
    answerError,
    answerCompletion,
    savedPath,
    listen.lines,
    meetingRunMode,
    saveAttempts,
    discardPendingOwner
  ])

  // M2-0430: the live recap's first token and its terminal state, as spans from the Stop click. Only the
  // run this meeting owns counts; WriteupSpans reports each span once per Stop. The answer hook keeps the
  // previous answer's text until the run's first chunk, which arrives over IPC after the render that
  // starts the run; so the text first seen for this run id is the baseline and the first change from it
  // is the first token.
  useEffect(() => {
    const target = liveRecapTargetRef.current
    if (!target || target.runId !== answerId || target.ownerId !== String(meetingStartRef.current)) return
    const baseline = recapBaselineRef.current
    if (baseline?.runId !== answerId) recapBaselineRef.current = { runId: answerId, text: answerText }
    else if (answerText !== baseline.text) writeupSpansRef.current.mark('stop_to_first_recap_token')
    if (!answerStreaming && answerCompletion && answerCompletion !== 'pending') {
      writeupSpansRef.current.mark('stop_to_recap_done')
    }
  }, [answerId, answerText, answerStreaming, answerCompletion])

  useAppSoundCues(ask.answer, settings?.soundCues, settings?.uiSounds)
  useQuietRelease(listen.listening, settings, suggest)

  const openSettings = useCallback((tab?: OpenTab, notice?: string): void => {
    setSettingsInitialTab(tab)
    setSettingsOpenSeq((n) => n + 1)
    setSettingsNotice(notice)
    setMinimized(false)
    setView('settings')
    setCollapsed(false)
    void preloadView('settings')
    void window.toto.windowMode('settings')
  }, [])

  // Hooks above every early return (sign-in wall / onboarding). React #300: the count must not change.
  const [demoDismissed, setDemoDismissed] = useState(false)
  const {
    memory,
    retireSpeculativeMeeting,
    showSpec,
    specWatermarkRef,
    historyRef,
    copilotHistoryRef,
    pendingUserRef,
    requireProvider,
    askScreen,
    submit,
    capture,
    tryAdoptSpeculative,
    onStop,
    retryAnswer,
    goDeeper,
    clearAnswer: clearLiveAnswer
  } = useAskController({
    ask,
    suggest,
    speculative,
    listen,
    settings,
    patch,
    auth,
    input,
    setInput,
    view,
    setView,
    setCollapsed,
    minimized,
    unminimize,
    revealForVoiceAsk,
    mode,
    interventionGate,
    onQuestionRef,
    meetingStartRef,
    meetingSessionRef,
    coach,
    setCaptureError,
    setCapturing,
    capturingRef,
    setScreenCapturedAt,
    setFocusSignal,
    openSettings,
    setOperatorGateNotice,
    ownerKey
  })
  const openCoachEdgeTool = useCallback(
    (tool: 'prep' | 'demo', company?: string): void => {
      if (settings?.managedKeys?.includes('liveCoach') && !settings?.liveCoach) {
        openSettings('modes', 'Live Coach is managed off by your organization.')
        return
      }
      if (!settings?.liveCoach) void patch({ liveCoach: true })
      setCoachToolReq({ tool, ...(company ? { company } : {}), seq: ++coachToolSeqRef.current })
    },
    [openSettings, patch, settings?.liveCoach, settings?.managedKeys]
  )
  const submitAskPrompt = useCallback(
    (prompt: string): void => {
      const q = prompt.trim()
      if (!q || !requireProvider()) return
      if (minimized) unminimize()
      setView('answer')
      setCollapsed(false)
      const id = ask.run({ mode: 'answer', prompt: q, inputOrigin: 'user-typed', history: historyRef.current })
      pendingUserRef.current = { id, q }
    },
    [ask.run, historyRef, minimized, pendingUserRef, requireProvider, setCollapsed, setView, unminimize]
  )
  const clearAnswer = useCallback(() => {
    setDemoDismissed(true)
    clearLiveAnswer()
  }, [clearLiveAnswer])
  const { factCheck, whatNext, spotlightRef, onQuickAction } = useQuickActions({
    ask,
    suggest,
    listen,
    settings,
    input,
    setInput,
    setView,
    setCollapsed,
    setCaptureError,
    requireProvider,
    askScreen,
    tryAdoptSpeculative,
    historyRef,
    copilotHistoryRef,
    pendingUserRef
  })

  // Review screen's "Generate follow-up" — there is no separate follow-up agent; the Métis base Dust
  // agent (default, see DUST_BASE_AGENT_ID) drafts follow-ups too. Renders inline on Review (no view
  // change, unlike spotlightRef/whatNext). Cascades into Dust whenever Dust is configured, regardless of
  // which provider is active for everyday Q&A (e.g. Kimi) — see isDustReady.
  //
  // Deliberately NO agentOverride: a follow-up is generic email drafting that the speed pin already routes to the
  // base Dust agent (index.ts's "provider === 'dust' && !req.agentOverride" gate). Without the pin the designed
  // Dust-down failover (allowCrossProviderFailover) still lets a cloud provider draft the email.
  // Whether to weave our wins / case studies (held by the Spotlight Ref agent) into a grounded summary.
  // On by default when Spotlight Ref is reachable — the user asked for wins surfaced by default while
  // still being able to turn them off. Ignored when Spotlight Ref is not connected (nothing to ground).
  const [includeWins, setIncludeWins] = useState(true)
  const spotlightRefReady = isSpotlightRefReady(
    settings?.hasKeys ?? {},
    settings?.dustWorkspaceId ?? '',
    settings?.providerModelsSpotlightRef ?? {},
    null
  )

  // Best-effort one-shot lookup of relevant customer wins from the Spotlight Ref agent — the ONLY agent
  // that holds our success stories. Runs a self-contained ask on a unique id and collects its text; it
  // does not go through any useAsk hook, and every stream handler filters by that id, so it can never
  // pollute the live answer/suggest/follow-up streams. Never rejects: a Dust hiccup just yields '' and the
  // email is drafted without wins. Returns '' when nothing relevant is on file.
  const fetchSpotlightWins = useCallback(
    async (topic: string): Promise<string> => {
      const refAgent = settings?.providerModelsSpotlightRef?.['dust'] ?? ''
      return spotlightRefReady && refAgent ? fetchSpotlightWinsFrom(refAgent, topic) : ''
    },
    [spotlightRefReady, settings?.providerModelsSpotlightRef]
  )

  // "Email recap": a paste-ready follow-up email built from the meeting. Drafted by the BASE Métis agent
  // in Dust (the default agent, the same one the Dust CLI uses) — providerOverride 'dust' with NO
  // agentOverride, which the interactive routing resolves to the base agent AND keeps failover-safe (a
  // Dust outage falls over to a configured cloud provider rather than dead-ending). No Dust configured at
  // all → the active provider drafts it; the email no longer HARD-requires Dust. Spotlight Ref is used
  // ONLY as the source of the success stories, fetched separately and woven in when the wins toggle is on.
  const generateFollowup = useCallback(async () => {
    const recapText = (pastMeeting ? pastMeeting.recap : ask.answer?.text) ?? ''
    if (!recapText.trim()) return
    const title = pastMeeting?.title
    let winsBlock = ''
    if (includeWins && spotlightRefReady) {
      const wins = await fetchSpotlightWins(title || recapText.slice(0, 240))
      if (wins && !/^none\.?$/i.test(wins)) {
        winsBlock =
          '\n\nRelevant proven wins from our reference library (weave in ONLY the genuinely relevant ones, ' +
          `one short line each, never invent):\n${wins}`
      }
    }
    const ready = isDustReady(settings?.hasKeys ?? {}, settings?.dustWorkspaceId ?? '', settings?.providerModels ?? {})
    followup.run({
      ...emailRecapAsk(title, recapText, winsBlock),
      ...(ready ? { providerOverride: 'dust' as const } : {})
    })
  }, [
    pastMeeting,
    ask.answer,
    followup.run,
    includeWins,
    spotlightRefReady,
    fetchSpotlightWins,
    settings?.hasKeys,
    settings?.dustWorkspaceId,
    settings?.providerModels
  ])

  // Cold Calling Mode "Book meetings": drafts outreach for everyone in the coaching notes' "People to invite or send
  // to". Manual click only (Review's Book meetings / Redo chip): it can reach a real scheduling tool via Dust.
  const generateBookMeetings = useCallback(() => {
    const notes = coaching.answer?.text ?? ''
    if (!notes.trim()) return
    const dustReady = isDustReady(
      settings?.hasKeys ?? {},
      settings?.dustWorkspaceId ?? '',
      settings?.providerModels ?? {}
    )
    booking.run({ ...bookMeetingsAsk(notes), ...(dustReady ? { providerOverride: 'dust' as const } : {}) })
  }, [coaching.answer, booking.run, settings?.hasKeys, settings?.dustWorkspaceId, settings?.providerModels])

  // A Settings language change applies to the RUNNING session; listen.setLanguage is a no-op when unchanged.
  useEffect(() => {
    if (!listen.listening) return
    void listen.setLanguage(settings?.asrLanguage ?? 'auto')
  }, [listen.listening, listen.setLanguage, settings?.asrLanguage])

  const startListen = useCallback(
    (rescueExisting = true, acceptedCloudConsent?: CloudSpeechConsentAcknowledgement, afterStart?: () => void) => {
      // PLAN.md P2.2b #2: Listen is Operator-gated, checked synchronously against the synced `settings` (no IPC
      // round trip, MQA-285): a refused seat never touches the mic; an unconfigured Operator is not gated.
      if (noticeIfBlocked(listenGate(auth.status), setOperatorGateNotice)) return
      const refusal = listenOperatorGateNotice(settings ?? {})
      if (refusal) {
        setOperatorGateNotice(refusal)
        return
      }
      const source = settings?.audioSource ?? 'both'
      if (!cloudConsentFlow.authorizeSettingsStart(settings, rescueExisting, acceptedCloudConsent, afterStart)) return
      if (listen.listening && stopInProgress(meetingSessionRef.current)) {
        // Never abort the drain. One rule for every caller: join it, save the meeting being left, start once.
        const again = (): void => startListen(rescueExisting, acceptedCloudConsent, afterStart)
        if (newMeetingWaitRef.current || askBeforeDroppingSpeech(navigationGuard, listen.stopWaiting(), again)) return
        newMeetingWaitRef.current = true
        const saves = drainAction(meetingSessionRef.current) !== 'none' // a reset or quit hand-off saves from its own callback
        advanceMeetingSession(meetingSessionRef, 'hand-off')
        const owner = meetingStartRef.current
        const retiring = retiringMeeting(owner, liveRecapTargetRef.current, listen.lines, listen.getLines)
        const snapshot = ask.cancel()
        listen.stop(() => {
          newMeetingWaitRef.current = false
          advanceMeetingSession(meetingSessionRef, 'drained') // settled: the start below must not wait again
          if (saves) void persistLiveMeetingOnExitRef.current?.(snapshot, undefined, retiring)
          if (owner === meetingStartRef.current) startListen(false, acceptedCloudConsent, afterStart)
        })
        listen.endStopWait() // a model that has not loaded is not waited for once a new meeting is asked for
        return
      }
      advanceMeetingSession(meetingSessionRef, 'start')
      objectionStopFiredRef.current = false
      setConsentObjectionStopped(false)
      writeupSpansRef.current.reset() // spans belong to the Stop of the session being left, never the next one
      setRecapSkipped(false)
      if (typeof meetingSaveRetry !== 'undefined') meetingSaveRetry?.leaveMeeting()
      // Rescue a previous session's unsaved transcript before listen.clear() wipes it (idempotent via savedRef).
      if (rescueExisting && !listen.listening && listen.lines.length) {
        beginOwnedMeetingExit(ask.cancel, (snapshot) => {
          void persistLiveMeetingOnExitRef.current?.(snapshot)
        })
      }
      // The rescue captured the old owner synchronously; nothing from it may attach to the next start id.
      liveRecapTargetRef.current = null
      setView('copilot')
      setPastMeeting(null) // the Review being left, live or past, must not come back on the next Stop
      setCollapsed(false)
      meetingStartRef.current = nextMeetingStart(meetingStartRef.current)
      retireSpeculativeMeeting()
      meetingPauseRef.current = freshMeetingPauseClock()
      savedRef.current = ''
      setSavedPath(null)
      savingPromiseRef.current = null // this meeting hasn't autosaved yet — don't let a PRIOR meeting's
      // already-settled save promise be read as if it belonged to this one (see its own declaration comment).
      setSaveError(null)
      setSaveAttempts(0)
      setSaveGaveUp(false)
      listen.clear()
      refreshEntityNames() // names renamed in the brain since the last save reach this session's ASR casing
      suggest.clear()
      followup.clear() // a new meeting is about to be viewed — a stale draft from whatever was reviewed
      // before must never carry over and render/send as this meeting's follow-up (see followup's own
      // declaration comment above).
      coaching.clear() // same reasoning — a prior cold call's coaching notes must never bleed into this one
      booking.clear()
      // A new meeting is the natural conversation boundary (main resets the Dust conversation on
      // listening:on for the same reason) — ad-hoc Q&A from before the meeting must not ride into
      // mid-meeting asks/fact-checks via these refs.
      memory.newThread()
      copilotHistoryRef.current = []
      pendingUserRef.current = null
      // A new meeting seeds the ephemeral transcriptShown from the saved default; it never writes back.
      setTranscriptShown(settings?.showLiveTranscript ?? false)
      if (settings?.playListenChime ?? true) playListenChime()
      {
        const engine = resolveListenEngine(settings)
        void listen.start(
          source,
          settings?.asrQuality ?? 'best',
          engine,
          settings?.asrLanguage ?? 'auto',
          meetingStartRef.current,
          acceptedCloudConsent
        )
        afterStart?.()
      }
    },
    [
      listen.listening,
      listen.lines,
      listen.clear,
      listen.start,
      listen.getLines,
      listen.stop,
      ask.cancel,
      refreshEntityNames,
      suggest.clear,
      retireSpeculativeMeeting,
      followup.clear,
      coaching.clear,
      booking.clear,
      settings?.audioSource,
      settings?.asrQuality,
      settings?.asrEngine,
      settings?.asrLanguage,
      settings?.enterpriseLive,
      settings?.cloudSttProvider,
      settings?.brokerSpeech,
      cloudConsentFlow.authorizeSettingsStart,
      settings?.playListenChime,
      settings?.showLiveTranscript,
      settings?.operatorUrl,
      auth.status,
      settings?.operatorConfigured,
      meetingSaveRetry,
      settings?.operatorTier,
      settings?.operatorEntitlements,
      settings?.operatorEntitlementsAt
    ]
  )

  // Recap fires after the drain. A worker crash is that Stop. Coaching is a second ask.
  const liveTitle = (): string => defaultMeetingTitle(listen.lines, meetingRunMode())
  const cloudCoachOn = afterMeetingCoachEnabled(settings)
  const generateColdCallCoaching = useCallback(() => {
    if (!coldCallSummarySelected(classifiedLiveMode(meetingRunMode(), liveTitle()))) return undefined
    const tx = listen.text()
    if (!tx.trim()) return undefined
    const dustReady = isDustReady(
      settings?.hasKeys ?? {},
      settings?.dustWorkspaceId ?? '',
      settings?.providerModels ?? {}
    )
    coaching.run({ ...coldCallCoachingAsk(tx), ...(dustReady ? { providerOverride: 'dust' as const } : {}) })
  }, [
    listen.lines,
    listen.text,
    coaching.run,
    meetingRunMode,
    settings?.hasKeys,
    settings?.dustWorkspaceId,
    settings?.providerModels
  ])

  const maybeFireRecap = useCallback(() => {
    if (listen.listening) return
    if (listen.crashed && meetingSessionRef.current.phase === 'live') {
      advanceMeetingSession(meetingSessionRef, 'stop')
      setView('review')
      setCollapsed(false)
    }
    const action = drainAction(meetingSessionRef.current) // 'save': Review was left mid-drain, no recap
    advanceMeetingSession(meetingSessionRef, 'drained')
    if (action === 'none') return
    const tx = listen.text()
    if (action === 'save') {
      if (tx.trim()) void saveLiveMeetingNowRef.current?.(listen.getLines(), meetingStartRef.current, '')
      return
    }
    if (!tx.trim()) {
      setRecapSkipped(false)
      return
    }
    // Transcription needs no AI provider but the recap does: with none, skip it and let Review show a neutral
    // "connect a provider" affordance (recapUnavailable). Local-summary readiness and the safety net count too.
    const canSummarize = !!settings?.providerReady || !!settings?.localSummaryReady || !!settings?.localFallbackReady
    const spans = writeupSpansRef.current
    const markSaved = (path: string | null): void => {
      if (path) spans.mark('stop_to_transcript_saved')
    }
    if (!canSummarize) {
      setRecapSkipped(true)
      ask.clear()
      // No recap: save now through the live saver so a keyless Done keeps the meeting. Idempotent via
      // savedRef; the leave-path saver cannot delete what Disregard throws away.
      void saveLiveMeetingNowRef.current?.(listen.getLines(), meetingStartRef.current, '')?.then(markSaved)
      return
    }
    // M2-0430: save when the drain completes, before the recap, so History does not wait on a model.
    // The same live saver pins savedPath; the later recap write updates that file.
    void saveLiveMeetingNowRef.current?.(listen.getLines(), meetingStartRef.current, '')?.then(markSaved)
    setRecapSkipped(false)
    // Prefer mode:'summary' (base tier, local-eligible) when Métis Local should win; 'recap' is think tier, out of
    // local scope. Import already picks summary when local.
    const preferLocalSummary =
      !!settings?.localSummaryReady || (!settings?.providerReady && !!settings?.localFallbackReady)
    // Cascade into Dust whenever it's configured — UNLESS local summary is the intended path
    // (mirrors Summarize quick action). Dust override used to silently beat Local on every stop.
    const dustReady = isDustReady(
      settings?.hasKeys ?? {},
      settings?.dustWorkspaceId ?? '',
      settings?.providerModels ?? {}
    )
    setRecapSaveError(null)
    const runId = ask.run({
      mode: preferLocalSummary ? 'summary' : 'recap',
      transcript: tx,
      recapMode: savedRecapMode(meetingRunMode(), defaultMeetingTitle(listen.lines, meetingRunMode())),
      // Inert server-side for mode:'recap'/'summary' (the transcript alone builds the request) — but keeps
      // retryAnswer's replay-gate (ask.answer?.prompt) truthy so "Retry summary" works after a failure,
      // same reasoning as the Summarize quick action above.
      prompt: 'Summarize this meeting.',
      ...(dustReady && !preferLocalSummary ? { providerOverride: 'dust' as const } : {})
    })
    liveRecapTargetRef.current = {
      ownerId: String(meetingStartRef.current),
      runId,
      file: null,
      // A fresh meeting never inherits whatever ordinary answer happened to be visible before Stop.
      priorText: ''
    }
    if (cloudCoachOn && coldCallSummarySelected(classifiedLiveMode(meetingRunMode(), liveTitle())))
      generateColdCallCoaching()
  }, [
    listen.listening,
    listen.crashed,
    listen.text,
    listen.lines,
    listen.getLines,
    ask.run,
    ask.clear,
    settings?.providerReady,
    settings?.localSummaryReady,
    settings?.localFallbackReady,
    settings?.hasKeys,
    settings?.dustWorkspaceId,
    settings?.providerModels,
    cloudCoachOn,
    generateColdCallCoaching,
    meetingRunMode
  ])

  // listen.listening flips true -> false exactly once (the moment the post-stop drain settles), so this
  // effect is what actually fires a recap armed by endReview below.
  useEffect(() => {
    maybeFireRecap()
  }, [maybeFireRecap])

  const endReview = useCallback(() => {
    if (!canStop(meetingSessionRef.current)) return
    advanceMeetingSession(meetingSessionRef, 'stop')
    // MQA-285: recap/write must not block the Stop click. Warm the on-device sidecar in the background
    // with the transcript we have now so drain + recap do not pay a cold model load. listen.stop() is
    // itself a sync kickoff (drain is async); never await it here.
    // M2-0430: warm the SUMMARY slot with the recap's own prefix (the meeting from its start), so the
    // recap after the drain reuses it; 80,000 chars is the local summary transcript cap.
    writeupSpansRef.current.stop()
    void window.toto.localPrewarm(listen.text().trim().slice(0, 80_000) || 'warm', 'summary')
    listen.stop()
    setView('review')
    setCollapsed(false)
    maybeFireRecap() // covers the rare case where listen.listening is already false (no drain pending)
  }, [listen.stop, listen.text, maybeFireRecap])

  const handleConsentObjection = useCallback(() => {
    if (!listen.listening || objectionStopFiredRef.current) return
    objectionStopFiredRef.current = true
    ask.cancel()
    suggest.clear()
    advanceMeetingSession(meetingSessionRef, 'hand-off')
    // Require a fresh consent process before any future recording session may start.
    const managedConsent = latestSettingsRef.current?.managedKeys?.includes('recordingConsent')
    void patch({
      lastConsentReminderAt: 0,
      ...(managedConsent ? {} : { recordingConsent: false })
    })
    const finalizeStopped = (): void => {
      advanceMeetingSession(meetingSessionRef, 'drained')
      if (meetingStartRef.current > 0)
        void window.toto.discardDraftTranscript?.(meetingStartRef.current).catch(() => undefined)
      setView('answer')
      setCollapsed(false)
      setConsentObjectionStopped(true)
      void window.toto.notifyConsentRecordingStopped?.()
    }
    listen.stop(finalizeStopped)
  }, [listen.listening, listen.stop, ask.cancel, suggest.clear, patch, setView])

  useEffect(() => {
    return window.toto.onConsentObjection?.(() => {
      handleConsentObjection()
    })
  }, [handleConsentObjection])

  useEffect(() => {
    if (!listen.listening || objectionStopFiredRef.current || listen.lines.length === 0) return
    const tail = listen.lines.slice(-4)
    for (const line of tail) {
      if (detectConsentObjection(line.text).objected) {
        handleConsentObjection()
        return
      }
    }
  }, [listen.listening, listen.lines, handleConsentObjection])
  const startWatchdog = useStartWatchdog(
    listen.listening,
    !!(operatorGateNotice || listen.error || cloudConsentFlow.request || navigationGuardRequest),
    setOperatorGateNotice
  )
  // A start that began elsewhere clears the stale rights notice.
  useEffect(() => {
    if (listen.listening) setOperatorGateNotice((n) => (isListenRightsNotice(n) ? null : n))
  }, [listen.listening])
  const toggleListen = useCallback(
    () =>
      runListenToggle(
        {
          listening: listen.listening && !listen.stopWaiting(),
          stopInProgress: stopInProgress(meetingSessionRef.current)
        },
        {
          startListen: (onStarted) =>
            guardReviewNav(() => {
              startListen()
              onStarted()
            }, true),
          endReview,
          notify: rightsStart.refuseTo('listen'),
          watchdog: startWatchdog,
          preflight: () => defaultListenPreflight(settings?.audioSource)
        }
      ),
    [listen.listening, endReview, startListen, guardReviewNav, startWatchdog, settings?.audioSource]
  )

  // Persist a meeting's transcript immediately when a session is abandoned without a recap.
  const saveMeetingNow = useCallback(
    async (
      lines: TranscriptLine[],
      started: number,
      recapText: string,
      maxAttempts = MAX_SAVE_RETRIES,
      recapStatus?: RecapStatus
    ): Promise<string | null> => {
      const id = String(started)
      if (discardPendingOwnerRef.current === id || discardedMeetingRef.current === id) return null
      if (meetingSaveIsRedundant(lines.length, id, savedRef.current, claimedSavesRef.current)) return null
      claimedSavesRef.current.add(id) // before the first await; kept if it lands, released if it does not
      const title = defaultMeetingTitle(lines, meetingRunMode())
      const payload = {
        title,
        mode: meetingRunMode(),
        modesUsed: modesUsedFor(started),
        startedAt: started,
        durationMs: storedMeetingDurationMs(started, lines, Date.now()),
        lines,
        recap: recapText,
        ...(recapStatus ? { recapStatus } : {})
      }
      const retrySignal = typeof meetingSaveRetry === 'undefined' ? null : meetingSaveRetry.signal()
      const attempt = 0
      try {
        const r = await window.toto.saveTranscript(payload)
        return r.path
      } catch (e) {
        if (attempt >= maxAttempts) {
          claimedSavesRef.current.delete(id)
          if (meetingStartRef.current === started) {
            setSaveError(saveFailureReason(e)) // same banner as the auto-save ladder — same plain words
          }
          return null
        }
        const outcome = await retrySave(payload, {
          signal: retrySignal ?? new AbortController().signal,
          maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
          maxAttempts,
          attempt,
          resume: true,
          onAbortSync: () => claimedSavesRef.current.delete(id),
          save: async () => ({ path: (await window.toto.saveTranscript(payload)).path })
        })
        if (outcome.status === 'saved') return outcome.path
        if (outcome.status === 'failed') {
          claimedSavesRef.current.delete(id)
          if (meetingStartRef.current === started) setSaveError(saveFailureReason(outcome.error))
        }
        return null
      }
    },
    [meetingRunMode, modesUsedFor, meetingSaveRetry]
  )

  // Same durable save, but for a meeting that is still ON SCREEN in Review rather than being left behind,
  // so it publishes the outcome through the two handles discardMeeting reads (savingPromiseRef, then
  // savedPath/savedRef). Fire-and-forgetting a live save through saveMeetingNow leaves both null, and
  // "Disregard" then finds no path, skips main's confirm and its delete entirely, and silently KEEPS the
  // meeting — which is already queued for brain ingest (and wiki publishing) by the save that just landed.
  // saveMeetingNow itself must stay silent for the exit paths it also serves, hence a variant here.
  const saveLiveMeetingNow = useCallback(
    (lines: TranscriptLine[], started: number, recapText: string): Promise<string | null> => {
      const p = saveMeetingNow(lines, started, recapText).then((path) => {
        // The save can land after the user already started the NEXT meeting; claiming its path then would
        // be exactly the cross-session pollution saveMeetingNow avoids.
        if (path && meetingStartRef.current === started) {
          savedRef.current = String(started)
          setSavedPath(path)
        }
        return path
      })
      savingPromiseRef.current = p
      return p
    },
    [saveMeetingNow]
  )

  // Forward reference for maybeFireRecap (defined above saveMeetingNow) — same rationale as the ref above.
  const saveLiveMeetingNowRef = useRef<typeof saveLiveMeetingNow | null>(null)
  saveLiveMeetingNowRef.current = saveLiveMeetingNow

  // Leave/reset/quit rescue. The hook's synchronous cancel snapshot is the only terminal state accepted;
  // if it does not own this exact meeting+run, preserve the ASR transcript with no attributed recap.
  const persistLiveMeetingOnExit = useCallback(
    async (snapshot: AnswerState | null, maxAttempts = MAX_SAVE_RETRIES, retiring?: RetiringMeeting): Promise<void> => {
      // A retiring meeting (left during Stop's drain) saves under its own identity, recap target and drained lines.
      const started = retiring?.started ?? meetingStartRef.current
      const ownerId = String(started)
      if (discardPendingOwnerRef.current === ownerId) return
      const preserveDraft = async (): Promise<void> => {
        if (started > 0) await window.toto.preserveDraftTranscript(started).catch(() => ({ ok: false }))
      }
      if (discardedMeetingRef.current === ownerId) return
      const lines = retiring ? retiring.readLines() : [...listen.getLines()]
      if (!lines.length) {
        const pendingPath = savingPromiseRef.current ? await savingPromiseRef.current : null
        if (!pendingPath) await preserveDraft()
        return
      }
      const target = retiring ? retiring.target : liveRecapTargetRef.current
      const action = recapPersistAction(snapshot, target, ownerId)
      const actionKey = action ? recapWriteKey(action.ownerId, action.runId) : ''
      const pendingSave = savingPromiseRef.current
      const knownPath = savedRef.current === ownerId ? savedPath : null
      let result: Awaited<ReturnType<typeof persistRecapOnExit<string | null, { ok: boolean; error?: string }>>>
      try {
        result = await persistRecapOnExit({
          action,
          path: pendingSave ? pendingSave.then((path) => path ?? knownPath) : Promise.resolve(knownPath),
          isPersisted: () => !!actionKey && liveRecapWritesRef.current.has(actionKey),
          markPersisted: () => {
            if (actionKey) liveRecapWritesRef.current.add(actionKey)
          },
          create: (text, recapStatus) => saveMeetingNow(lines, started, text, maxAttempts, recapStatus),
          update: (path, text, recapStatus) => window.toto.recallUpdateRecap(path, text, recapStatus),
          coordinator: recapWriteCoordinatorRef.current
        })
      } catch {
        await preserveDraft()
        return
      }
      const hasDurableTranscript =
        (result.kind === 'created' && !!result.value) ||
        (result.kind === 'updated' && !!result.path) ||
        (result.kind === 'unchanged' && !!result.path)
      if (!hasDurableTranscript) await preserveDraft()
      if (result.kind !== 'updated' || !action) return
      if (result.outcome.status === 'current' && ('error' in result.outcome || !result.outcome.value.ok))
        liveRecapWritesRef.current.delete(actionKey)
      const currentTarget = liveRecapTargetRef.current
      if (
        String(meetingStartRef.current) !== ownerId ||
        !currentTarget ||
        currentTarget.ownerId !== ownerId ||
        currentTarget.runId !== action.runId ||
        result.outcome.status !== 'current'
      )
        return
      if ('error' in result.outcome) {
        setRecapSaveError(
          result.outcome.error instanceof Error ? result.outcome.error.message : 'Could not save the generated summary.'
        )
      } else if (!result.outcome.value.ok) {
        setRecapSaveError(result.outcome.value.error || 'Could not save the generated summary.')
      }
    },
    [listen.lines, listen.getLines, savedPath, saveMeetingNow]
  )
  const persistAndRetireLiveMeeting = useCallback(
    async (snapshot: AnswerState | null, maxAttempts?: number, retiring?: RetiringMeeting): Promise<void> => {
      const ownerId = String(retiring?.started ?? meetingStartRef.current)
      try {
        await persistLiveMeetingOnExit(snapshot, maxAttempts, retiring)
      } finally {
        retireRecapWriteKeys(liveRecapWritesRef.current, ownerId)
      }
    },
    [persistLiveMeetingOnExit]
  )
  persistLiveMeetingOnExitRef.current = persistAndRetireLiveMeeting
  const liveError = useRevokedMeetingSave(
    listen,
    { meetingStartRef, discardedMeetingRef, discardPendingOwnerRef, claimedSavesRef, savedRef },
    () => persistAndRetireLiveMeeting(ask.cancel(), 0)
  )

  // "New meeting" from the bar: preflight the rights, save the meeting being left, start fresh, toast to confirm.
  const newMeeting = useCallback(
    () =>
      rightsStart.start('new-meeting', settings?.audioSource, () => {
        if (!(listen.listening && stopInProgress(meetingSessionRef.current))) {
          beginOwnedMeetingExit(ask.cancel, (snapshot) => {
            void persistAndRetireLiveMeeting(snapshot)
          })
        }
        startListen(false, undefined, () => setNewMeetingToast(true)) // the toast waits for the real start
      }),
    [ask.cancel, persistAndRetireLiveMeeting, startListen, listen.listening, settings?.audioSource]
  )

  // Quit / Log out / quit-flush: stop a running capture, wait for its drain (capped), then one best-effort save.
  const flushLiveMeeting = useCallback(async (): Promise<void> => {
    if (meetingStartRef.current <= 0) return
    const retiring = retiringMeeting(meetingStartRef.current, liveRecapTargetRef.current, listen.lines, listen.getLines)
    if (listen.listening) {
      advanceMeetingSession(meetingSessionRef, 'hand-off')
      await drainWithCap(listen.stop, QUIT_DRAIN_CAP_MS)
    }
    await persistAndRetireLiveMeeting(ask.cancel(), 0, retiring)
  }, [ask.cancel, persistAndRetireLiveMeeting, listen.listening, listen.lines, listen.getLines, listen.stop])

  const quitApp = useCallback(async (): Promise<void> => {
    if (!(await okToLeave(navigationGuard))) return
    await flushLiveMeeting()
    await window.toto.quit()
  }, [flushLiveMeeting])

  const logOut = useCallback(async (): Promise<void> => {
    if (!(await okToLeave(navigationGuard))) return
    await flushLiveMeeting()
    // auth.signOut(), not window.toto.signOut(): only it also refresh()es auth.status, so the SignInWall gate
    // flips as soon as this resolves (see useAuth's signOut).
    await auth.signOut()
  }, [flushLiveMeeting, auth.signOut])

  const retryLiveRecap = useCallback(() => {
    const p = ask.answer?.prompt
    if (!p) return
    const priorText = ask.answer?.text ?? ''
    const runId = ask.retry()
    if (!runId) return
    liveRecapTargetRef.current = {
      ownerId: String(meetingStartRef.current),
      runId,
      file: savedPath,
      priorText
    }
    setRecapSaveError(null)
  }, [ask.answer, ask.retry, savedPath])

  const reset = useCallback(() => {
    setDemoDismissed(true)
    if (typeof meetingSaveRetry !== 'undefined') meetingSaveRetry?.leaveMeeting()
    const wasListening = listen.listening
    const recapSnapshot = ask.cancel()
    suggest.cancel()
    const owner = meetingStartRef.current
    const ownerKey = String(owner)
    const unsavedOutsideReview =
      !wasListening &&
      view !== 'review' &&
      listen.lines.length > 0 &&
      savedRef.current !== ownerKey &&
      discardedMeetingRef.current !== ownerKey
    const persistsOnExit =
      discardedMeetingRef.current !== ownerKey &&
      (wasListening || (view === 'review' && listen.lines.length > 0) || unsavedOutsideReview)
    const retiring = retiringMeeting(owner, liveRecapTargetRef.current, listen.lines, listen.getLines)
    if (persistsOnExit && !wasListening) void persistAndRetireLiveMeeting(recapSnapshot)
    liveRecapTargetRef.current = null
    // Held unsaved lines keep this id so quit and the next Listen claim one save. Every other
    // reset invalidates the meeting so a late save cannot publish onto the next lock.
    if (!unsavedOutsideReview) meetingStartRef.current = nextMeetingStart(meetingStartRef.current)
    const resetOwner = meetingStartRef.current
    if (wasListening) {
      listen.stop(() => {
        if (persistsOnExit) void persistLiveMeetingOnExitRef.current?.(recapSnapshot, undefined, retiring)
        // Clear only the transcript this reset retired, never a meeting that began while it drained.
        if (meetingStartRef.current === resetOwner) listen.clear()
      })
    }
    retireSpeculativeMeeting()
    meetingPauseRef.current = freshMeetingPauseClock()
    advanceMeetingSession(meetingSessionRef, 'hand-off') // abandons a recap armed on the drain, masks the drain
    setRecapSkipped(false)
    ask.clear()
    suggest.clear()
    followup.clear()
    if (!wasListening && !unsavedOutsideReview) listen.clear()
    memory.newThread()
    copilotHistoryRef.current = []
    pendingUserRef.current = null
    void window.toto.resetAskContext().catch(() => {})
    setInput('')
    setCaptureError(null)
    setPastMeeting(null) // a hotkey reset from a past-meeting Review must not poison the next live recap
    setView('answer')
    setCollapsed(false)
  }, [
    listen.listening,
    ask.cancel,
    ask.clear,
    suggest.cancel,
    suggest.clear,
    retireSpeculativeMeeting,
    followup.clear,
    listen.lines,
    listen.getLines,
    listen.stop,
    listen.clear,
    view,
    persistAndRetireLiveMeeting,
    meetingSaveRetry
  ])

  // Summary "Disregard": throw this meeting away instead of keeping it. By the time the post-meeting
  // Review shows, the transcript has usually auto-saved to the meetings folder, so discard = delete that
  // file (main pops its own native confirm) then leave. A session that never saved (no savedPath) has
  // nothing on disk — just leave. Either way, mark this meeting handled so no exit-path re-persists it.
  const discardMeeting = useCallback(async (): Promise<void> => {
    const started = meetingStartRef.current
    const ownerId = String(started)
    if (discardPendingOwnerRef.current === ownerId || discardedMeetingRef.current === ownerId) return
    // Record intent before the first await. Clear a delayed save retry synchronously; the ref guards
    // callbacks that have already entered the event queue while the state update cleans up the effect.
    discardPendingOwnerRef.current = ownerId
    setDiscardPendingOwner(ownerId)
    if (typeof meetingSaveRetry !== 'undefined') meetingSaveRetry?.leaveMeeting()
    if (saveRetryTimerRef.current) {
      clearTimeout(saveRetryTimerRef.current)
      saveRetryTimerRef.current = null
    }
    const clearDiscardIntent = (): void => {
      if (discardPendingOwnerRef.current !== ownerId) return
      discardPendingOwnerRef.current = null
      setDiscardPendingOwner(null)
    }
    const setDiscardError = (message: string | null): void => {
      if (String(meetingStartRef.current) === ownerId) setSaveError(message)
    }
    // An autosave triggered by the recap settling (the effect above) can still be in flight here — there's
    // no "saving" indicator on screen, so a click landing in that window used to read savedPath as still
    // null, skip the delete branch entirely, and let the save land moments later anyway. Await it so the
    // decision below always reads the FINAL outcome instead of a stale null.
    try {
      const inFlightPath = savingPromiseRef.current ? await savingPromiseRef.current : null
      if (discardPendingOwnerRef.current !== ownerId || String(meetingStartRef.current) !== ownerId) {
        clearDiscardIntent()
        return
      }
      const path = inFlightPath ?? savedPath
      const deleted = deletedTranscriptForDiscardRef.current
      const priorDeletedPaths = deleted?.ownerId === ownerId ? deleted.paths : []
      const result = await window.toto.discardSavedTranscript(
        started,
        defaultMeetingTitle(listen.lines, mode),
        path && !priorDeletedPaths.includes(path) ? path : undefined
      )
      const confirmedDeletedPaths = [...new Set([...priorDeletedPaths, ...(result.deletedPaths ?? [])])]
      if (confirmedDeletedPaths.length || result.ok) {
        deletedTranscriptForDiscardRef.current = { ownerId, paths: confirmedDeletedPaths }
      }
      if (!result.ok) {
        setDiscardError(result.error === 'cancelled' ? null : result.error || 'Could not delete the saved transcript.')
        clearDiscardIntent() // native confirmation was cancelled or exact durable deletion failed
        return
      }
      const discarded = await window.toto.discardDraftTranscript(started)
      if (!discarded.ok) {
        setDiscardError(discarded.error || 'Could not remove the autosaved draft. Try Disregard again.')
        clearDiscardIntent()
        return
      }
      discardedMeetingRef.current = ownerId
      const stillOwnsCurrentMeeting = String(meetingStartRef.current) === ownerId
      if (stillOwnsCurrentMeeting) savedRef.current = ownerId
      clearDiscardIntent()
      // Main may finish deletion after the renderer has moved on. Finish A's durable cleanup, but never
      // let A's late completion mark or reset the successor meeting.
      if (stillOwnsCurrentMeeting) reset()
    } catch {
      setDiscardError('Could not remove the autosaved draft. Try Disregard again.')
      clearDiscardIntent()
    }
  }, [savedPath, listen.lines, mode, reset, meetingSaveRetry])

  // The live transcript lives in Copilot. A screen answer can replace that view during a meeting, so
  // the first Transcript click must return to Copilot and show it; a pressed-looking button with an
  // invisible transcript would be a no-op. Subsequent clicks in Copilot toggle the session-only view.
  const toggleTranscript = useCallback(() => {
    if (view !== 'copilot' || collapsed) {
      setTranscriptShown(true)
      setCollapsed(false)
      setView('copilot')
      return
    }
    setTranscriptShown((v) => !v)
  }, [view, collapsed, setView])

  // Stabilized Bar callbacks (previously fresh inline arrow functions on every render) — a prerequisite
  // for React.memo(Bar) to actually skip re-renders; an unstable prop defeats memo's shallow comparison
  // regardless of how many other props are stable.
  const onTogglePause = useCallback(() => {
    if (!listen.listening) return
    if (listen.paused) listen.resume()
    else listen.pause()
    meetingPauseRef.current = setMeetingPaused(meetingPauseRef.current, !listen.paused, Date.now())
  }, [listen.listening, listen.paused, listen.resume, listen.pause])
  const onSetMode = useCallback((m: ConversationMode) => void patch({ mode: m }), [patch])
  const onToggleThinking = useCallback(() => {
    void patch({ thinkingMode: settings?.thinkingMode === 'always' ? 'auto' : 'always' })
  }, [patch, settings?.thinkingMode])

  // recapGen.run()'s own state update lands via React's startTransition (state.ts run()), so for one
  // render it's possible for recapGenTarget to already point at a NEW file while recapGen.answer still
  // holds a PREVIOUS, already-settled result (e.g. the last retroactive generation). This ref is the
  // generation TOKEN: set synchronously (no transition) the instant a new run starts, so anything that
  // needs to know "does this belong to the CURRENT generation, or a stale/superseded one" — the
  // persist-on-settle effect, reviewBody's render — can compare against it instead of trusting whatever
  // recapGen.answer happens to hold on a given render.
  const recapGenRunIdRef = useRef('')
  // Latest-ref mirror of recapGen.answer (updated every render, like autosaveLinesRef above) — lets
  // generateSavedRecap read the CURRENT text synchronously without needing recapGen.answer in its own
  // useCallback deps (which would recreate it, and everything memoized on it, on every streamed token).
  const recapGenAnswerRef = useRef<AnswerState | null>(null)
  recapGenAnswerRef.current = recapGen.answer
  // Snapshot of recapGen's text at the MOMENT a new run starts — see resolveReviewRecap's recapGenAwaitingFirstToken
  // for why: run() deliberately keeps the previous answer's text on screen until its own first real chunk
  // lands, which is correct for a same-target retry but would flash a DIFFERENT meeting's stale recap here.
  const recapGenPrevTextRef = useRef('')
  // Guards the persist write against firing twice for the SAME settled result. Keyed by the run's own id
  // (not a bare boolean) so a second generation started before the first one's disk write resolves doesn't
  // get blocked by it — they can legitimately overlap (different target files, no shared resource).
  const recapPersistingRef = useRef('')

  // Generates + persists a recap for an already-SAVED meeting (the retroactive "Generate recap" button, or a
  // Regenerate), with the meeting's own mode. Reuses the useAsk() machinery live meetings use (recapGen), just
  // targeting a file on disk instead of the live session's own autosave path.
  const generateSavedRecap = useCallback(
    (file: string, lines: TranscriptLine[], priorText = '', meetingMode?: string) => {
      const transcript = transcriptToText(lines)
      if (!transcript) return // nothing to summarize (e.g. a silent recording)
      // Prefer local summary when ready (parity with live stop + Summarize); always 'recap' skipped Métis Local.
      const preferLocalSummary =
        !!settings?.localSummaryReady || (!settings?.providerReady && !!settings?.localFallbackReady)
      const dustReady = isDustReady(
        settings?.hasKeys ?? {},
        settings?.dustWorkspaceId ?? '',
        settings?.providerModels ?? {}
      )
      setRecapSaveError(null) // a retry must not carry the previous attempt's write failure on screen
      // Snapshot BEFORE run() — see recapGenPrevTextRef's comment above.
      recapGenPrevTextRef.current = recapGenAnswerRef.current?.text ?? ''
      const runId = recapGen.run({
        mode: preferLocalSummary ? 'summary' : 'recap',
        transcript,
        recapMode: savedRecapMode(meetingMode), // the meeting's own layout, not whatever mode is selected now
        prompt: 'Summarize this meeting.',
        ...(dustReady && !preferLocalSummary ? { providerOverride: 'dust' as const } : {})
      })
      recapGenRunIdRef.current = runId
      setRecapGenTarget({ ownerId: file, runId, file, priorText })
    },
    [
      recapGen.run,
      settings?.hasKeys,
      settings?.dustWorkspaceId,
      settings?.providerModels,
      settings?.localSummaryReady,
      settings?.localFallbackReady,
      settings?.providerReady
    ]
  )

  // Persist-on-settle effect for recapGen — mirrors the live auto-save effect above, but gated on
  // recapGenTarget rather than `view`, since this can fire from ANY view (a background import can settle
  // while History, or even a different live meeting, is showing). Depend on primitives, not the answer
  // object, so stream deltas don't re-trigger the effect.
  const recapGenId = recapGen.answer?.id ?? ''
  const recapGenStreaming = recapGen.answer?.streaming ?? false
  const recapGenText = recapGen.answer?.text ?? ''
  const recapGenError = recapGen.answer?.error ?? null
  const recapGenCompletion = recapGen.answer?.completion
  useEffect(() => {
    if (!recapGenTarget) return
    if (recapGenId !== recapGenRunIdRef.current) return // see recapGenRunIdRef's comment above
    const action = recapPersistAction(
      recapGenId
        ? {
            id: recapGenId,
            text: recapGenText,
            streaming: recapGenStreaming,
            error: recapGenError,
            completion: recapGenCompletion
          }
        : null,
      recapGenTarget,
      recapGenTarget.ownerId
    )
    if (action) {
      if (!action.file) return
      if (recapPersistingRef.current === recapGenId) return
      recapPersistingRef.current = recapGenId
      const owningId = recapGenId // this run's token — only IT may release recapGenTarget below
      void (async () => {
        const outcome = await recapWriteCoordinatorRef.current.write(action.file!, owningId, () =>
          window.toto.recallUpdateRecap(action.file!, action.text, action.recapStatus)
        )
        try {
          if (outcome.status === 'superseded') return
          if (
            recapGenRunIdRef.current !== owningId ||
            recapGenTarget?.ownerId !== action.ownerId ||
            recapGenTarget.runId !== owningId
          )
            return
          if ('error' in outcome) throw outcome.error
          const r = outcome.value
          // recallUpdateRecap RESOLVES with {ok:false} for every real failure (file locked by OneDrive/AV,
          // undecryptable on this device, a recap the payload schema rejects as over-long) and only
          // REJECTS when the IPC plumbing itself is gone — so falling through to the success path below
          // took the exact branch the catch was written to avoid: the target got released, Review flipped
          // back to the still-empty saved recap, and the generated text (the only copy left) vanished.
          if (!r.ok) {
            setRecapSaveError(r.error || 'Could not save the generated summary.')
            return
          }
          setRecapSaveError(null)
          // Functional update: read whichever past meeting is open NOW, not whatever was captured when
          // this effect started — the user may have opened a DIFFERENT one while the write was in flight,
          // and a stale closure here would paint THIS text onto THAT meeting instead.
          setPastMeeting((prev) => (prev && prev.file === action.file ? withGeneratedRecap(prev, action) : prev))
          // Only release the target if a NEWER generation hasn't already taken it over — that one owns it
          // now and must not have it wiped out from under it by this older run settling late.
          if (recapGenRunIdRef.current === owningId) setRecapGenTarget(null)
        } catch (e) {
          // Persistence failure is rare. Deliberately do NOT clear recapGenTarget here: doing so would flip
          // Review's view back to the still-empty saved recap and the freshly generated text — the only
          // copy of it left — would vanish. Leaving the target set keeps recapGen's generated text on
          // screen instead; not retried automatically, same contract as the live-session save path.
          setRecapSaveError(e instanceof Error ? e.message : 'Could not save the generated summary.')
        } finally {
          if (recapPersistingRef.current === owningId) recapPersistingRef.current = ''
        }
      })()
      return
    }
    // Settled with an error, or with nothing at all (empty text, no error — a hollow completion): leave
    // recapGenTarget SET rather than clearing it. Clearing would flip Review back to the still-empty saved
    // recap and drop the failure on the floor one frame after it appeared; leaving it set keeps Review
    // reading recapGen's answer (error + the existing Retry affordance) until the user retries or navigates
    // away. reviewBody synthesizes a readable message for the empty-no-error case (recapGenDisplay below).
  }, [recapGenTarget, recapGenId, recapGenStreaming, recapGenText, recapGenError, recapGenCompletion])

  const manualRecapWriteSeqRef = useRef(0)
  const updateRecapManually = useCallback(async (file: string, recap: string) => {
    const runId = `manual-${++manualRecapWriteSeqRef.current}`
    const outcome = await recapWriteCoordinatorRef.current.write(file, runId, () =>
      // Deliberately omit recapStatus: the storage contract preserves the existing durable status for a
      // human edit. Sharing the coordinator ensures this later edit lands after an in-flight generation.
      window.toto.recallUpdateRecap(file, recap)
    )
    if (outcome.status === 'superseded') {
      return { ok: false, error: 'A newer summary update finished first. Review the notes and try again.' }
    }
    if ('error' in outcome) throw outcome.error
    if (outcome.value.ok) {
      setRecapGenTarget((current) =>
        current?.file && recapFileIdentity(current.file) === recapFileIdentity(file) ? null : current
      )
      setRecapSaveError(null)
    }
    return outcome.value
  }, [])

  // Open a saved meeting from History as a read-only recap (Cluely recap detail) via the recall:read IPC.
  // A caller that shows the failure itself (a History row's explicit download) passes `reportError`.
  const pastOpenGate = useMemo(createLatestGate, [])
  const openPastMeeting = useCallback(
    async (file: string, reportError?: (message: string) => void) => {
      setOpenMeetingError(null)
      followup.clear() // the viewed meeting is about to change — a stale draft from whatever was reviewed
      // before must never carry over and render/send as THIS meeting's follow-up (see followup's own
      // declaration comment above; this is the CRITICAL cross-meeting leak's primary repro path).
      // Last open wins: a cloud-only download that finishes after the person picked another meeting, or went
      // to another view, must not pull them back (the same ordering guard Review keeps for savedPath).
      const token = pastOpenGate.begin()
      const startView = viewRef.current
      advanceMeetingSession(meetingSessionRef, 'leave') // before the slow read: the drain can end during it
      const r = await window.toto.recallRead(file)
      const wanted = openedMeetingStillWanted(pastOpenGate, token, startView, viewRef.current)
      if (!r.ok) {
        // recallRead already returns an exact, actionable message (not found / undecryptable on this
        // device / invalid name) — surface it instead of leaving the click looking completely dead.
        if (reportError) reportError(r.error || 'Could not open that meeting.')
        else if (wanted) setOpenMeetingError(r.error || 'Could not open that meeting.')
        return
      }
      if (!wanted) return
      setOpenMeetingError(null)
      setPastMeeting({
        file,
        title: r.title || 'Meeting',
        date: r.startedAt ? new Date(r.startedAt).toLocaleString() : '',
        recap: r.recap || '',
        recapStatus: r.recapStatus,
        lines: r.lines || [],
        startedAt: r.startedAt || 0,
        durationMs: r.durationMs,
        confidential: !!r.confidential,
        recovered: r.recovered === true,
        mode: r.mode,
        ...pastMeetingMarkers(r)
      })
      setView('review')
      setCollapsed(false)
    },
    [followup.clear, pastOpenGate]
  )

  // Resume session: re-enter the meeting live; the prior recap seeds the copilot memory once the start lands, also after a drain.
  const resumePastMeeting = useCallback(() => {
    if (newMeetingWaitRef.current) return // a start already waits for this drain and wins; the Review stays until it lands
    const pm = pastMeeting
    rightsStart.start('resume', settings?.audioSource, () => {
      setPastMeeting(null) // only once the start is allowed: a refused start leaves the Review on screen
      startListen(true, undefined, () => {
        copilotHistoryRef.current = [] // drop the prior session's memory before (maybe) seeding the recap
        if (pm?.recap?.trim()) {
          copilotHistoryRef.current = [
            { role: 'user', content: 'Context from the earlier part of this meeting:\n' + pm.recap.slice(0, 4000) },
            { role: 'assistant', content: 'Understood. Continuing from there.' }
          ]
        }
      })
    })
  }, [pastMeeting, startListen, settings?.audioSource])
  const cancelSpeakToWriteRef = useRef<(() => boolean) | null>(null)
  useGlobalHotkeys({
    flushLiveMeeting,
    settings,
    auth,
    minimized,
    unminimize,
    guardReviewNav,
    setView,
    listen,
    setCollapsed,
    setFocusSignal,
    rightEdgePresentation,
    setRightEdgeReaderRequest,
    rightEdgeDismissalLockRef,
    setRightEdgeDockDismissed,
    dispatchAutoHide,
    reset,
    toggleListen,
    capture,
    factCheck,
    whatNext,
    onQuickAction,
    spotlightRef,
    openSettingsDefault,
    ask,
    suggest,
    onStop,
    rightEdgeReaderShown,
    hideRightEdgeReader,
    view,
    confirmReviewNavigation,
    pastMeeting,
    meetingSessionRef,
    persistAndRetireLiveMeeting,
    liveRecapTargetRef,
    setPastMeeting,
    closeRightEdgeDock,
    collapsed,
    viewRef,
    setUpdateReady,
    cancelSpeakToWriteRef
  })

  // BrainView is reachable from two different entry points — Settings' "Intelligence dashboard" card and
  // RecallView/History's own Intelligence button — so remember which one was actually used and have its
  // Back arrow return there, instead of a single hardcoded destination.
  const brainReturnViewRef = useRef<View>('history')

  // The full Mantu Intelligence dashboard is its own BrowserWindow — once it's actually open, the bar's
  // History/Intelligence panel is just competing with it for screen space. Collapse back to the idle bar
  // (same minimize Escape already does) so the dashboard window is what the user looks at next, not a
  // still-expanded panel behind it. Wired into both real "open the dashboard" entry points below: History's
  // own button and the in-bar BrainView glance's footer button.
  const minimizeForIntelligence = useCallback((): void => {
    setView('answer')
    setCollapsed(true)
    if (rightEdgePresentation) closeRightEdgeDock()
  }, [closeRightEdgeDock, rightEdgePresentation])

  // The dock needs the same standalone Intelligence route as History and BrainView. Do not hand it
  // minimizeForIntelligence directly: that only collapses the overlay and would falsely imply a dashboard
  // opened. Keeping the IPC and failure normalization in App lets the compact dock remain presentation-only.
  const openIntelligenceDashboard = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (capturing || capturingRef.current)
      return { ok: false, error: 'Wait for screen capture to finish before opening Mantu Intelligence.' }
    if (!(await approveReviewNav()))
      return { ok: false, error: 'Save or discard the recap before opening Mantu Intelligence.' }
    try {
      const result = await window.toto.brainOpenDashboard()
      if (!result.ok) return { ok: false, error: result.error || 'Could not open Mantu Intelligence.' }
      minimizeForIntelligence()
      return { ok: true }
    } catch {
      return { ok: false, error: 'Could not open Mantu Intelligence.' }
    }
  }, [approveReviewNav, capturing, minimizeForIntelligence])

  // Panel body — memoized so state changes unrelated to the active view/answer (typing in the ask input, the
  // elapsed-meeting clock, focus signals, etc.) don't rebuild this whole element tree on every App render.
  // Without this, `body` was a fresh JSX literal every render, which defeated memo(Bar)'s shallow prop
  // comparison for its `body` prop no matter how stable every OTHER prop was. Must sit above the early-return
  // gates below — every hook here runs unconditionally before them (see onQuickAction's comment above).
  // One useMemo PER view branch, not one shared memo over all seven: a single memo's dep array unioned every
  // branch's dependencies, so a streaming suggest.answer flush (60/sec) rebuilt whatever panel was open (a fresh
  // <Settings> per frame re-rendered ~5000 lines). Per-branch memos keep each element's identity stable unless
  // ITS OWN inputs change, so React bails out of the untouched subtree entirely.
  const settingsBody = useMemo(() => {
    if (!settings) return null
    return (
      <Settings
        refreshSettings={refresh}
        settings={settings}
        patch={patch}
        saveKey={saveKey}
        recoverEncryptedProfile={recoverEncryptedProfile}
        clearKey={clearKey}
        testKey={testKey}
        initialTab={settingsInitialTab}
        initialTabSeq={settingsOpenSeq}
        notice={settingsNotice}
        onClose={() => setView('answer')}
        onQuit={quitApp}
        onLogout={logOut}
        listening={listen.listening}
        navigationGuard={navigationGuard}
        onOpenIntelligence={() => {
          brainReturnViewRef.current = 'settings'
          setMinimized(false)
          setCollapsed(false)
          setView('brain')
        }}
        onOpenHistory={() => {
          setMinimized(false)
          setCollapsed(false)
          setView('history')
        }}
        onOpenMeeting={(file) => void openPastMeeting(file)}
        onToggleListen={toggleListen}
        onCapture={capture}
        onQuickAction={onQuickAction}
        onToggleStealth={onToggleStealth}
        onOpenCoachTool={openCoachEdgeTool}
        onReset={reset}
      />
    )
  }, [
    settings,
    refresh,
    patch,
    saveKey,
    recoverEncryptedProfile,
    clearKey,
    testKey,
    settingsInitialTab,
    settingsOpenSeq,
    settingsNotice,
    quitApp,
    logOut,
    listen.listening,
    navigationGuard,
    openPastMeeting,
    toggleListen,
    capture,
    onQuickAction,
    onToggleStealth,
    openCoachEdgeTool,
    reset
  ])
  const historyBody = useMemo(
    () => (
      <RecallView
        onOpenFolder={async () => {
          // openMeetingsFolder resolves to a non-empty error string on failure (folder missing/moved,
          // couldn't launch the OS file browser) instead of throwing — surface it instead of discarding
          // it, which the old fire-and-forget `void` call used to do silently.
          const err = await window.toto.openMeetingsFolder()
          if (err) setOpenMeetingError(err)
        }}
        onBack={() => setView('answer')}
        onConnectCalendar={() => {
          setSettingsInitialTab('meetings')
          setSettingsNotice(undefined)
          setView('settings')
          setCollapsed(false)
        }}
        onNewChat={reset}
        // savedPath is the FULL path returned by the save IPC; RecallView's rows compare against the bare
        // basename (m.file), so passing the full path here never matched and the "Just saved" badge never
        // showed. Derive the basename (handling both '/' and Windows '\\' separators) before passing it.
        activeFile={savedPath ? savedPath.split(/[\\/]/).pop() : undefined}
        onOpenMeeting={openPastMeeting}
        onIntelligence={() => {
          brainReturnViewRef.current = 'history'
          setView('brain')
        }}
        // No-provider messaging (GraphBar's "Index meetings" failure) needs a real way out — every view
        // in this app lives in the same window as Settings, so this is just the same openSettings('ai')
        // used by Review's own recapUnavailable CTA, not a new cross-window mechanism.
        onOpenSettings={() => openSettings('ai')}
        onDashboardOpen={minimizeForIntelligence}
      />
    ),
    [reset, savedPath, openPastMeeting, openSettings, minimizeForIntelligence]
  )
  const brainBody = useMemo(
    () => (
      <BrainView
        onBack={() => setView(brainReturnViewRef.current)}
        onOpenMeeting={openPastMeeting}
        onOpenSettings={() => openSettings('ai')}
        onDashboardOpen={minimizeForIntelligence}
      />
    ),
    [openPastMeeting, openSettings, minimizeForIntelligence]
  )
  const agendaBody = useMemo(() => <AgendaView onClose={() => setView('answer')} />, [setView])
  const { copilotBody, answerBody, demoBody } = useAnswerContainer({
    listen,
    suggest,
    speculative,
    ask,
    showSpec,
    specWatermarkRef,
    meetingStartRef,
    mode,
    liveError,
    captureError,
    setCaptureError,
    autosaveWarn,
    transcriptShown,
    settings,
    endReview,
    capturing,
    retryAnswer,
    goDeeper,
    captureAccel,
    rightEdgePresentation,
    openSettings,
    liveRecapRunId: liveRecapTargetRef.current?.runId
  })
  const reviewBody = useMemo(() => {
    // Live summary is this meeting's recap run; History shows the saved past-meeting recap.
    const pm = pastMeeting
    const { generatingThisPm, recapGenDisplay, displayedRecapStatus, liveRecap } = resolveReviewRecap({
      pastMeeting: pm,
      recapGenTargetFile: recapGenTarget?.file,
      recapGenAnswer: recapGen.answer,
      recapGenRunId: recapGenRunIdRef.current,
      recapGenPrevText: recapGenPrevTextRef.current,
      liveAnswer: ask.answer,
      liveRecapRunId: liveRecapTargetRef.current?.runId ?? '',
      transcriptEmpty: !listen.text().trim()
    })
    return (
      <Review
        mode={reviewModeFor(!!pm, pm?.mode, classifiedLiveMode(meetingRunMode(), liveTitle()))}
        recap={
          generatingThisPm
            ? recapGenDisplay
            : pm
              ? { id: 'past', text: pm.recap, streaming: false, error: null, prompt: '' }
              : liveRecap
        }
        recapStatus={displayedRecapStatus}
        lines={pm ? pm.lines : listen.lines}
        savedPath={pm ? pm.file : savedPath}
        saveError={pm ? null : saveError}
        saveAttempts={pm ? 0 : saveAttempts}
        maxSaveAttempts={MAX_SAVE_RETRIES}
        saveGaveUp={pm ? false : saveGaveUp}
        startedAt={pm ? pm.startedAt : meetingStartRef.current}
        durationMs={pm?.durationMs}
        showTranscript={settings?.showFullTranscriptInReview ?? false}
        meetingMeta={pm ? { title: pm.title, date: pm.date } : undefined}
        recovered={pm?.recovered === true}
        confidential={pm ? pm.confidential : false}
        {...reviewMarkerProps(pm)}
        summaryOnly={!pm && isSummaryOnlyProfile(resolveEnterpriseLiveProfile(settings?.enterpriseLive ?? settings))}
        followupDraft={followup.answer}
        winsToggle={spotlightRefReady ? { on: includeWins, onToggle: setIncludeWins } : undefined}
        onGenerateFollowup={generateFollowup}
        onGenerateRecap={
          pm && pm.lines.length > 0 // nothing to summarize without transcript lines: no button, not a silent no-op
            ? () => {
                if (requireProvider('summary')) generateSavedRecap(pm.file, pm.lines, pm.recap, pm.mode)
              }
            : undefined
        }
        onRetryRecap={
          pm
            ? () => {
                if (requireProvider('summary')) generateSavedRecap(pm.file, pm.lines, pm.recap, pm.mode)
              }
            : retryLiveRecap
        }
        mcpConnections={settings?.mcpConnections ?? []}
        coach={{ enabled: coachOn, snapshot: pm ? null : coachSnapshotRef.current }}
        finishingTranscript={listen.listening}
        onOpenFolder={async () => {
          // openMeetingsFolder resolves to a non-empty error string on failure (folder missing/moved,
          // couldn't launch the OS file browser) instead of throwing — surface it instead of discarding
          // it, which the old fire-and-forget `void` call used to do silently.
          const err = await window.toto.openMeetingsFolder()
          if (err) setOpenMeetingError(err)
        }}
        onSave={pm ? undefined : manualSave}
        onDiscard={pm ? undefined : discardMeeting}
        onResume={pm ? resumePastMeeting : undefined}
        onOpenPastMeeting={openPastMeeting}
        isPastMeeting={!!pm}
        navigationGuard={navigationGuard}
        onDirtyChange={onReviewDirtyChange}
        // Live-session-only: the recap was intentionally skipped (no AI provider configured) rather than
        // fired and left to fail with a red error — see maybeFireRecap. Past meetings already have their
        // own "no notes saved" copy for a keyless failure, so this never applies to them.
        recapUnavailable={
          !pm && recapSkipped
            ? {
                message: 'Connect an AI provider to summarize.',
                onOpenSettings: () => openSettings('ai')
              }
            : undefined
        }
        onRecapSaved={
          pm ? (recap) => setPastMeeting((prev) => (prev ? withEditedRecap(prev, recap) : prev)) : undefined
        }
        onUpdateRecap={updateRecapManually}
        onDone={
          pm
            ? () => {
                setPastMeeting(null)
                setView('history')
              }
            : reset
        }
        coldCall={
          !pm && cloudCoachOn && coldCallSummarySelected(classifiedLiveMode(meetingRunMode(), liveTitle()))
            ? {
                coaching: coaching.answer,
                onRetryCoaching: listen.lines.some((line) => !line.provisional && line.text.trim())
                  ? generateColdCallCoaching
                  : undefined,
                booking: booking.answer,
                onBookMeetings: generateBookMeetings
              }
            : undefined
        }
      />
    )
  }, [
    pastMeeting,
    recapGenTarget,
    recapGen.answer,
    ask.answer,
    listen.lines,
    savedPath,
    saveError,
    saveAttempts,
    saveGaveUp,
    settings?.showFullTranscriptInReview,
    settings?.mcpConnections,
    followup.answer,
    generateFollowup,
    requireProvider,
    generateSavedRecap,
    retryLiveRecap,
    manualSave,
    discardMeeting,
    resumePastMeeting,
    openPastMeeting,
    reset,
    recapSkipped,
    openSettings,
    mode,
    cloudCoachOn,
    coaching.answer,
    generateColdCallCoaching,
    booking.answer,
    generateBookMeetings,
    updateRecapManually,
    navigationGuard,
    listen.listening,
    coachOn
  ])
  const demoActive = !demoDismissed && !ask.answer && !capturing && !suggest.answer && !captureError
  const activeDemoView = demoActive && (DEMO === 'answer' || DEMO === 'copilot' || DEMO === 'history') && view === DEMO
  const body: JSX.Element | null = activeDemoView
    ? demoBody
    : overlayShowsSettingsSheet(view, minimized) && settings
      ? settingsBody
      : view === 'history'
        ? historyBody
        : view === 'brain'
          ? brainBody
          : view === 'agenda'
            ? agendaBody
            : view === 'copilot'
              ? copilotBody
              : view === 'review'
                ? reviewBody
                : answerBody

  const dismissExternalPreBrief = useCallback(() => setExternalPreBrief(null), [])
  const startExternalPreBriefListen = useCallback(() => {
    dismissExternalPreBrief()
    if (!listen.listening) toggleListen()
  }, [dismissExternalPreBrief, listen.listening, toggleListen])
  const openExternalPreBriefCoach = useCallback(() => {
    const company = externalPreBrief?.company?.trim() || ''
    setExternalPreBrief(null)
    if (settings?.managedKeys?.includes('liveCoach') && !settings?.liveCoach) {
      setView('brain')
      return
    }
    openCoachEdgeTool('prep', company || undefined)
  }, [externalPreBrief?.company, openCoachEdgeTool, setView, settings?.liveCoach, settings?.managedKeys])

  const gateView = renderAppGate({
    licenseEnforced,
    licenseGate,
    recheckLicenseGate,
    settings,
    windowDrag,
    setRoot,
    auth,
    view,
    settingsBody,
    openSettings,
    saveKey,
    recoverEncryptedProfile,
    patch,
    refresh,
    bootError,
    settingsBootError,
    bootSlow
  })
  if (gateView) return gateView

  const panelOpen = body != null && !collapsed
  // The collapse-chevron only has something to do when there's actual content behind it. Idle (no
  // answer, no history/settings/review open) means toggling `collapsed` flips a bit nothing reads —
  // a click that visibly does nothing reads as a broken button, so disable it instead.
  const canTogglePanel = body != null
  const answerView = view === 'answer' || view === 'copilot'
  // Answer / live-copilot render INSIDE the expanded bar (one surface: big input → body → toolbar at the
  // bottom). Only the full views (settings / history / review / agenda) render as a panel below the bar.
  // On the right edge the dock holds a one-line summary of the answer or suggestion, never the full body: that
  // mounts only in the Reader (RE-L05), which the dock's Open ↗ opens.
  const islandAnswer = deriveIslandAnswer({
    demo: demoActive ? DEMO : null,
    view,
    suggestAnswer: suggest.answer,
    capturing,
    askAnswer: ask.answer?.id && ask.answer.id === liveRecapTargetRef.current?.runId ? null : ask.answer,
    captureError
  })
  const barBody =
    !answerView || collapsed ? undefined : !rightEdgePresentation ? (
      body
    ) : islandAnswer ? (
      <RightEdgeAnswerSummary
        text={islandAnswer.text}
        streaming={islandAnswer.streaming}
        error={islandAnswer.error}
        strings={rightEdgeCopy}
      />
    ) : undefined
  // On the right edge the full views are Readers (RightEdgeReader), never a panel under the dock.
  const isPanelBody = body != null && !answerView && !(rightEdgePresentation && readerKindForView(view) !== null)
  // Edge chrome is for the compact Ask/Copilot surface only. Full product views (Settings, History,
  // Review, Agenda, Intelligence) replace it instead of rendering beneath the dock or being squeezed
  // into its 360px native window.
  const rightEdgeDockVisible = rightEdgePresentation && !isPanelBody
  // An actual answer/suggestion is open → the bar shows the ← back arrow + the follow-up placeholder.
  const hasAnswer =
    (view === 'answer' && (!!ask.answer || capturing || (demoActive && DEMO === 'answer'))) ||
    (view === 'copilot' && (!!suggest.answer || (demoActive && DEMO === 'copilot')))
  // Screen-freshness chip when the active answer was grounded in a screenshot — Bar ticks its own label.
  const ctxCapturedAt = showingScreenChip ? screenCapturedAt : null
  // Recording chrome (Heard live chip, timer, Pause/Stop, Transcript pill, Quick Actions, the consent reminder,
  // the listening glass tint) must vanish the INSTANT Stop is initiated, not lag behind listen.listening, which stays
  // true while listen.ts drains sealed audio. endReview() flips `view` to 'review' synchronously, so gate on the view.
  const showListeningChrome = listen.listening && view !== 'review' && !stopInProgress(meetingSessionRef.current)
  // The right-edge native rest surface is only 52px wide. Never mount Bar-only meeting controls or
  // notices beside its rail: those normal-flow siblings are what leaked a clipped “Mic silent” message
  // across the user's desktop. The dock receives its live notice through its own bounded, scrollable body.
  const showWideMeetingChrome = showListeningChrome && !rightEdgeDockVisible
  // The Reader's approval and error Details, and its header status (the attention tone while an action waits).
  const readerDetailErrors = rightEdgeDetailErrors(ask.answer?.error, captureError, liveError, openMeetingError)
  const readerTone = rightEdgeReaderTone({
    attention: !!commandState.proposalId,
    thinking: !!(capturing || ask.answer?.streaming || suggest.answer?.streaming),
    listening: showListeningChrome,
    paused: listen.paused
  })
  const rightEdgeReaderBody =
    rightEdgeReaderKind === 'answer' ? (
      answerView ? (
        body
      ) : (
        answerBody
      )
    ) : rightEdgeReaderKind === 'transcript' ? (
      <RightEdgeReaderTranscript
        lines={listen.lines}
        strings={rightEdgeCopy}
        youLabel={micSpeakerLabel(settings?.profile)}
      />
    ) : rightEdgeReaderKind === 'details' ? (
      <RightEdgeReaderDetails commandState={commandState} errors={readerDetailErrors} strings={rightEdgeCopy} />
    ) : rightEdgeReaderKind === 'history' ? (
      historyBody
    ) : rightEdgeReaderKind === 'review' ? (
      reviewBody
    ) : rightEdgeReaderKind === 'agenda' ? (
      agendaBody
    ) : rightEdgeReaderKind === 'brain' ? (
      brainBody
    ) : null

  return (
    <BarContainer
      externalPreBrief={
        <MeetingOverlayPrompts
          payload={externalPreBrief}
          listening={listen.listening}
          onRecordFromPrompt={startExternalPreBriefListen}
          onDismiss={dismissExternalPreBrief}
          onOpenCoach={openExternalPreBriefCoach}
          onStartListen={startExternalPreBriefListen}
          stealth={hiddenFromScreenShare(settings?.contentProtection)}
          overlayHidden={isExternalPreBriefOverlayHidden({
            overlayPeeked: Boolean(overlayPeeked),
            overlayLayout,
            overlaySurfaceRevealed: Boolean(overlaySurfaceRevealed),
            overlaySpring
          })}
        />
      }
      setRoot={setRoot}
      minimized={minimized}
      windowDrag={windowDrag}
      onOverlayPointerEnter={onOverlayPointerEnter}
      onOverlayPointerLeave={onOverlayPointerLeave}
      view={view}
      rightEdgeDockVisible={rightEdgeDockVisible}
      overlayPeeked={overlayPeeked}
      settings={settings}
      showListeningChrome={showListeningChrome}
      navigationGuard={navigationGuard}
      navigationGuardRequest={navigationGuardRequest}
      commandState={commandState}
      cloudConsentFlow={cloudConsentFlow}
      startListen={startListen}
      updateReady={updateReady}
      setUpdateReady={setUpdateReady}
      newMeetingToast={newMeetingToast}
      setNewMeetingToast={setNewMeetingToast}
      recoveredDraftCount={recoveredDraftCount}
      setRecoveredDraftCount={setRecoveredDraftCount}
      setView={setView}
      visibilityToast={visibilityToast}
      setVisibilityToast={setVisibilityToast}
      openMeetingError={openMeetingError}
      setOpenMeetingError={setOpenMeetingError}
      operatorGateNotice={operatorGateNotice}
      setOperatorGateNotice={setOperatorGateNotice}
      rightsStart={rightsStart}
      toggleListen={toggleListen}
      newMeeting={newMeeting}
      resumePastMeeting={resumePastMeeting}
      listen={listen}
      consentReminderOpen={consentReminderOpen}
      setConsentReminderOpen={setConsentReminderOpen}
      consentObjectionStopped={consentObjectionStopped}
      onDismissConsentObjectionStopped={() => setConsentObjectionStopped(false)}
      onConsentObjectionStop={handleConsentObjection}
      patch={patch}
      openSettings={openSettings}
      coach={coach}
      meetingSessionRef={meetingSessionRef}
      showBarOrb={showBarOrb}
      ask={ask}
      suggest={suggest}
      unminimize={unminimize}
      overlayOrbStyle={overlayOrbStyle}
      overlayLayout={overlayLayout}
      revealOverlay={revealOverlay}
      rightEdgeReaderShown={rightEdgeReaderShown}
      overlayIdle={overlayIdle}
      overlaySpring={overlaySpring}
      rightEdgePresentation={rightEdgePresentation}
      circleRestSpring={circleRestSpring}
      overlaySurfaceRevealed={overlaySurfaceRevealed}
      setOverlaySpring={setOverlaySpring}
      overlayRevealedRef={overlayRevealedRef}
      parkCurrentOverlayAfterHide={parkCurrentOverlayAfterHide}
      setCircleRestSpring={setCircleRestSpring}
      commitCircleRestMinimize={commitCircleRestMinimize}
      closeRightEdgeDock={closeRightEdgeDock}
      focusSignal={focusSignal}
      input={input}
      setInput={setInput}
      submit={submit}
      onStop={onStop}
      rightEdge={rightEdge}
      capturing={capturing}
      barBody={barBody}
      meetingStartRef={meetingStartRef}
      meetingPauseRef={meetingPauseRef}
      onTogglePause={onTogglePause}
      toggleTranscript={toggleTranscript}
      collapsed={collapsed}
      setCollapsed={setCollapsed}
      transcriptShown={transcriptShown}
      capture={capture}
      openIntelligenceDashboard={openIntelligenceDashboard}
      spotlightRef={spotlightRef}
      spotlightRefReady={spotlightRefReady}
      onBarHistory={onBarHistory}
      openPastMeeting={openPastMeeting}
      liveError={liveError}
      onBarSettings={onBarSettings}
      openRightEdgeReader={openRightEdgeReader}
      submitAskPrompt={submitAskPrompt}
      coachToolReq={coachToolReq}
      onClearCoachToolReq={clearCoachToolReq}
      openCoachEdgeTool={openCoachEdgeTool}
      readerDetailErrors={readerDetailErrors}
      rightEdgeCopy={rightEdgeCopy}
      rightEdgeReaderKind={rightEdgeReaderKind}
      readerTone={readerTone}
      leaveRightEdgeReader={leaveRightEdgeReader}
      hideRightEdgeReader={hideRightEdgeReader}
      rightEdgeReaderScroll={rightEdgeReaderScroll}
      rightEdgeReaderBody={rightEdgeReaderBody}
      showWideMeetingChrome={showWideMeetingChrome}
      onQuickAction={onQuickAction}
      recapSaveError={recapSaveError}
      setRecapSaveError={setRecapSaveError}
      failoverDismissedAt={failoverDismissedAt}
      setFailoverDismissedAt={setFailoverDismissedAt}
      refresh={refresh}
      nudgeExpired={nudgeExpired}
      isPanelBody={isPanelBody}
      panelOpen={panelOpen}
      body={body}
      captureAccel={captureAccel}
      mode={mode}
      onSetMode={onSetMode}
      hasAnswer={hasAnswer}
      clearAnswer={clearAnswer}
      ctxCapturedAt={ctxCapturedAt}
      onToggleThinking={onToggleThinking}
      onBarMinimize={onBarMinimize}
      canMinimize={canMinimize}
      onToggleStealth={onToggleStealth}
      onTogglePanel={onTogglePanel}
      stealthLocked={stealthLocked}
      canTogglePanel={canTogglePanel}
      cancelSpeakToWriteRef={cancelSpeakToWriteRef}
    />
  )
}
