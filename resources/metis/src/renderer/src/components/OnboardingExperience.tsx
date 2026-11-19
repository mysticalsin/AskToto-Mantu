/**
 * Métis onboarding as an EXPERIENCE: the exclusive narrative tour from hero to Ready. Its deliberate
 * constraints (real checks, the guarded Act 2 demo, Ready as the only finish, the skip control after the
 * permissions step) are recorded in docs/design/ONBOARDING-FLOW.md ("Component notes").
 */
import { useCallback, useEffect, useRef, useState, Suspense, useLayoutEffect } from 'react'
import {
  Check,
  Cloud,
  KeyRound,
  MessageSquare,
  TrendingUp,
  UserSearch,
  CalendarDays,
  Handshake,
  Headphones,
  Phone,
  Presentation,
  Users,
  Volume2,
  VolumeX
} from 'lucide-react'
import type {
  AsrAssetsStatus,
  ConversationMode,
  LocalModelSummary,
  ProfileRecoveryResult,
  PublicSettings
} from '@shared/ipc'
import type { CloudSpeechCapability } from '@shared/cloud-speech'
import { ScreenSetupActions, resumeSetupAtLoad, screenRowStatus, useScreenSetup } from './OnboardingScreenSetup'
import { MicSetupActions, requestSetupMic } from './OnboardingMicSetup'
import type { OverlayLayout } from '@shared/overlay-chrome'
import type { OverlayPlacement } from '@shared/overlay-placement'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'
import { PROVIDERS, type ProviderId } from '@shared/providers'
import { PERMISSIONS_POLL_MS } from '../state'
import { InlineOrb } from './AgentStatus'
import { MetisMark } from './MetisMark'
import { ActLicense } from './OnboardingLicenseScene'
import { OnboardingInterviewScene, useInterviewAvailability } from './OnboardingInterviewScene'
import { OnboardingSkip } from './OnboardingSkip'
import { createOnboardingSkip, type OnboardingSkipOutcome } from '../lib/onboarding-skip'
export { licenseErrorMessage } from './OnboardingLicenseScene'
import { HeroWelcome, OnboardingHeroVideo, prefersReducedMotion } from './OnboardingWelcomeScene'
import { OnboardingSignInScene } from './OnboardingSignInScene'
import { OnboardingWindowControls } from './OnboardingWindowControls'
import { prefetchOnboardingDemoChunks } from '../lib/onboarding-demo-prefetch'
// Keep the scripted demo ready when the user reaches Reveal; its heavy Answer/Copilot
// children remain lazy inside the demo scene.
import { OnboardingDemoScene } from './OnboardingDemoScene'
import { OnboardingAppearance } from './OnboardingAppearance'
import { KineticGrid } from './onboarding/KineticGrid'
import { shouldMountKineticGrid } from '../lib/onboarding-kinetic-grid'
import { isWindows } from '../lib/keys'
import { onAppActive } from '../lib/permission-ask'
import { ONBOARDING_PERSONAS, type OnboardingPersonaId } from '../lib/persona-vibe'
import {
  canMarkOnboardingDone,
  canSkipOnboarding,
  sceneAfterAppearance,
  sceneAfterInterview,
  sceneAfterLicense,
  sceneAfterPersonalize,
  sceneAfterReveal,
  sceneAfterSetup,
  sceneAfterHero,
  sceneAfterSignIn,
  type OnboardingScene
} from '../lib/onboarding-flow'
import {
  appearanceSettingsPatch,
  resolveOnboardingPlacementSync,
  saveOnboardingAppearanceChoice,
  seedOnboardingAppearance,
  seedOnboardingMode,
  seedOnboardingPlacement
} from '../lib/onboarding-appearance'
import { persistOverlayPlacement } from '../lib/overlay-placement-save'
import { onboardingReadinessCopy } from '../lib/onboarding-readiness-copy'
import {
  createOnboardingCompletionFlow,
  ENCRYPTED_PROFILE_RECOVERY_UNCONFIRMED_MESSAGE,
  encryptedProfileRecoveryFailureMessage,
  isEncryptedProfileRecoveryError,
  ONBOARDING_COMPLETION_STALL_MS,
  persistOnboardingCompletion,
  type OnboardingCompletionOutcome,
  type OnboardingCompletionState
} from '../lib/onboarding-completion'
import { createOnboardingMusicBed, haltAllOnboardingAudio, lockOnboardingAudio } from '../lib/onboarding-music'
import {
  closeOnboardingPortal,
  disposePortalAudio,
  playBarLand,
  playPortalOpen,
  requestBarLand,
  requestOnboardingPortalOpen
} from '../lib/onboarding-portal'
import {
  TELL_THE_ROOM_CHECKBOX,
  TELL_THE_ROOM_LEAD,
  TELL_THE_ROOM_QUOTE,
  TELL_THE_ROOM_READY,
  TELL_THE_ROOM_TITLE,
  TELL_THE_ROOM_WHY
} from '../lib/onboarding-tell-the-room'
import { playOnboardingVideo } from '../lib/onboarding-hero-video'
export { speechPackAllowsEnsure, speechPackSetupRowVisible } from '../lib/local-speech-pack-policy'
import { speechPackAllowsEnsure } from '../lib/local-speech-pack-policy'
import { packageModeFromStateSnapshot } from '../lib/package-profile-readiness'
import { allowsAutomaticAsrSetup, leanCloudRow, type OnboardingPackageMode } from '../lib/product-speech-onboarding'
import { MiniToggle } from './OnboardingMiniToggle'
import { useSceneHeadingFocus } from '../lib/use-scene-heading-focus'
import { OperatorReportingCaption } from '../features/settings/OperatorReportingSection'
import { useCloudSpeechCapability } from '../lib/use-cloud-speech-capability'
import {
  IDLE_ASR_STATUS,
  ASR_SETUP_FAIL_OPEN_MS,
  ASR_SETUP_RETRY_TIMEOUT_MS,
  asrAssetsRowStatus,
  asrEnsureFailureStatus,
  asrRowNeedsRepair,
  asrRowNeedsRetry,
  asrStatusIsReady,
  asrStatusWhileStillDownloading,
  firstRunCanFinish,
  micRowStatus,
  setupContinueLabel,
  setupRowLoadingPercent,
  setupRowsForSpeechPackPolicy,
  summarizeSetupRows,
  type SetupRow,
  type SetupRowState,
  type SetupScanSummary
} from '../lib/onboarding-setup-rows'
export {
  ASR_SETUP_FAIL_OPEN_MS,
  ASR_SETUP_RETRY_TIMEOUT_MS,
  asrAssetsRowStatus,
  asrEnsureFailureStatus,
  asrRowNeedsRepair,
  asrRowNeedsRetry,
  asrStatusIsReady,
  firstRunCanFinish,
  micRowStatus,
  setupContinueLabel,
  setupRowLoadingPercent,
  setupRowsForSpeechPackPolicy,
  summarizeSetupRows,
  type SetupRow,
  type SetupRowState,
  type SetupScanSummary
} from '../lib/onboarding-setup-rows'

const PERSONA_ICONS: Record<OnboardingPersonaId, typeof MessageSquare> = {
  general: MessageSquare,
  meeting: CalendarDays,
  sales: TrendingUp,
  recruiting: UserSearch,
  interview: Users,
  negotiation: Handshake,
  presentation: Presentation,
  support: Headphones,
  'cold-call': Phone
}

export interface OnboardingExperienceProps {
  /** Re-reads settings from main (feature 003: the Sign in step shows Dust as connected right away). */
  refreshSettings?: () => Promise<unknown> | void
  /** Act 6 (Ready, MQA-283): durable completion then one-way window replacement. The destination is
   *  carried through the trusted main-process launch path so the optional AI action opens Settings in
   *  the replacement window, not a BrowserWindow about to be destroyed. */
  onDone: (result: {
    /** Only set when the user picked a persona card. Replay leaves the saved persona untouched otherwise. */
    mode?: ConversationMode
    recordingConsent: boolean
    destination: 'answer' | 'settings'
  }) => void | Promise<void>
  /** Unused. Skip is gone — the tour must be completed. */
  /** Ready's OPTIONAL "Add your own AI provider" link (never a gate) — opens Settings' AI tab. Omitted
   *  in contexts with no Settings surface to open (the link itself does not render without it). */
  onOpenAiSettings?: () => void
  /** Act 3's AI-readiness row (providerReady/provider) and screen-context opt-out toggle (screenAsk)
   *  read straight from the live settings snapshot — the same one OnboardingV2 already threads to the
   *  legacy provider step. Optional so a caller that only wants the narrative shell (or an older test)
   *  keeps compiling; both rows fall back to an honest "still checking" / no-toggle state without it. */
  settings?: PublicSettings
  /** Required to flip `screenAsk` from the opt-out toggle. Same function OnboardingV2 already calls to
   *  persist `mode`/`recordingConsent` out of this component. */
  patch?: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  /** Finish controls wait for the first authorization verdict, so required SSO never has a silent save failure. */
  authReady?: boolean
  /** Creates a fresh local profile only after the native confirmation archives the existing encrypted one. */
  recoverEncryptedProfile?: () => Promise<ProfileRecoveryResult>
}

/** Wave 5 — problem story (docs/ONBOARDING-EXPERIENCE.md Scene 2): staged lines, one at a time. */
const PROBLEM_STORY: string[] = [
  "You're in the meeting.",
  'The question lands on you.',
  'You know that you know it.',
  '…and the moment passes.'
]

// 'license' is deliberately NOT in GUIDED_SCENES. It only appears after personalize when
// settings.licenseGateEnabled is true. Dots track the guided acts Example walks:
// problem → reveal → appearance → setup → personalize. See onboarding-flow.ts.
type Scene = OnboardingScene

// Hero and Ready are the bookends. Dots track the guided acts in between.
const GUIDED_SCENES: Scene[] = ['signin', 'setup', 'appearance'] // feature 003: the three steps between Welcome and Done

// Lives in its own reserved-height row above the scene content (see the render below) rather than an
// absolute overlay — an overlay collided with scene headings that sit close to the top on taller scenes
// (e.g. "Your setup"'s 6 rows push the h2 up into where an absolutely-positioned dot row would sit).
function ActProgress({ scene }: { scene: Scene }): JSX.Element | null {
  const idx = GUIDED_SCENES.indexOf(scene)
  if (idx < 0) return null
  return (
    <div className="fade-up flex items-center gap-1.5" aria-hidden="true">
      {GUIDED_SCENES.map((s, i) => (
        <span
          key={s}
          className={
            'h-1.5 rounded-full transition-all duration-300 ' +
            (i === idx
              ? 'w-5 bg-[var(--color-accent)]'
              : i < idx
                ? 'w-1.5 bg-[var(--color-accent)]/50'
                : 'w-1.5 bg-white/15')
          }
        />
      ))}
    </div>
  )
}

function TellTheRoomCard({
  consent,
  onConsent
}: {
  consent: boolean
  onConsent: (next: boolean) => void
}): JSX.Element {
  return (
    <div className="onboard-glass onboard-tell-card">
      <h3>{TELL_THE_ROOM_TITLE}</h3>
      <p>{TELL_THE_ROOM_LEAD}</p>
      <p className="onboard-tell-quote">{TELL_THE_ROOM_QUOTE}</p>
      <p className="onboard-tell-why">{TELL_THE_ROOM_WHY}</p>
      <label className="onboard-tell-check">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => onConsent(e.target.checked)}
          className="onboard-tell-check-box no-drag accent-[var(--color-accent)]"
        />
        <span>{TELL_THE_ROOM_CHECKBOX}</span>
      </label>
    </div>
  )
}

/** Act 3's AI row (MQA-279): "Ready" only ever means what `providerReady` means everywhere else in the
 *  app — main/index.ts's `publicSettings()` computes it as the SAME gate askStart's attempt()/failover
 *  chain enforce before a real ask is allowed through, so this can never show competence the product
 *  cannot back up. Cloudflare may be supplied by a verified managed licence or a user's own endpoint;
 *  readiness alone does not establish which credential path was used. No shared key is embedded in
 *  generic releases. A non-Cloudflare provider also reads as ready only when main confirms it.
 *  Never gates onboarding's Continue — adding a personal key stays optional, exactly as it is once
 *  onboarding finishes (Settings → AI). */
export function aiRowStatus(settings: Pick<PublicSettings, 'providerReady' | 'provider'> | null | undefined): {
  state: SetupRowState
  detail: string
} {
  if (!settings) return { state: 'checking', detail: '' }
  if (settings.providerReady) {
    return settings.provider === 'cloudflare'
      ? { state: 'ready', detail: 'Ready: Cloudflare AI connected' }
      : { state: 'ready', detail: `Ready: ${PROVIDERS[settings.provider].label} configured` }
  }
  return { state: 'action', detail: 'not configured yet' }
}

/** Optional local AI is distinct from the required on-device transcription assets. */
export function localModelRowStatus(
  model:
    | Pick<LocalModelSummary, 'ready' | 'unavailableReason' | 'downloadProgress' | 'minTotalRamGB'>
    | null
    | undefined,
  enabled = true,
  allowed = true
): { state: SetupRowState; detail: string; progress?: number } {
  if (!allowed) return { state: 'skipped', detail: 'Optional local AI is restricted by your organization.' }
  if (!enabled) return { state: 'skipped', detail: 'Optional local AI is off. Enable it in Settings when you need it.' }
  if (!model) return { state: 'checking', detail: '' }
  if (model.unavailableReason === 'insufficient-ram') {
    return {
      state: 'blocked',
      detail: `This device needs at least ${model.minTotalRamGB} GB of memory for the on-device model.`
    }
  }
  if (model.unavailableReason === 'insufficient-disk') {
    return {
      state: 'action',
      detail: 'Not enough free disk space for the on-device model.'
    }
  }
  if (model.unavailableReason === 'downloading') {
    const p = model.downloadProgress
    const real = p != null && p > 0 && p < 1
    return {
      state: 'loading',
      detail: real ? `Downloading ${Math.round(p * 100)}%` : 'Downloading…',
      progress: p
    }
  }
  if (model.unavailableReason === 'download-failed') {
    return { state: 'action', detail: 'Download failed. Check your connection and select Retry.' }
  }
  if (model.unavailableReason === 'not-downloaded') {
    return { state: 'action', detail: 'Not downloaded yet. Select Retry to download the on-device model.' }
  }
  if (model.ready) return { state: 'ready', detail: 'On-device model ready' }
  return { state: 'checking', detail: 'Checking the on-device model…' }
}

export function setupAsrBlocksContinue(
  rows: SetupRow[],
  asrStatus?: AsrAssetsStatus | null,
  failOpen = false
): boolean {
  // Latched fail-open: poll/ensure must never re-mute Continue after the timer.
  if (failOpen) return false
  if (summarizeSetupRows(rows).allReady) return false
  if (asrStatusIsReady(asrStatus)) return false
  // Fail-open: error unlocks Continue (Retry stays on the row).
  if (asrStatus?.status === 'error') return false
  const asr = rows.find((r) => r.key === 'asr')
  if (asr && (asr.state === 'ready' || asr.state === 'skipped')) return false
  if (!asr) return rows.length === 0
  return true
}

/** Fixed spark positions for the Ready ceremony (see ONBOARDING-FLOW.md "Component notes"). */
const READY_SPARKS: ReadonlyArray<{ x: number; y: number; delay: number }> = [
  { x: 34, y: -10, delay: 60 },
  { x: -30, y: -22, delay: 140 },
  { x: 22, y: 30, delay: 100 },
  { x: -34, y: 14, delay: 200 },
  { x: 4, y: -38, delay: 40 },
  { x: -8, y: 36, delay: 160 }
]

/** Act 6, Ready (MQA-283): the terminal act. `onOpenAiSettings` is optional, never a gate. */
function ActReady({
  mode,
  onFinish,
  onOpenAiSettings,
  asrReady,
  aiReady,
  asrHint,
  asrProgress,
  showAsrRetry,
  onRetryAsr,
  recoverEncryptedProfile,
  authReady = true
}: {
  mode: ConversationMode
  onFinish: (destination: 'answer' | 'settings') => Promise<boolean>
  onOpenAiSettings?: () => void
  asrReady: boolean
  aiReady: boolean
  asrHint: string
  asrProgress?: number
  showAsrRetry: boolean
  onRetryAsr: () => void
  recoverEncryptedProfile?: () => Promise<ProfileRecoveryResult>
  authReady?: boolean
}): JSX.Element {
  const [completion, setCompletion] = useState<OnboardingCompletionState>({ busy: false, error: null })
  const [completionStalled, setCompletionStalled] = useState(false)
  const [recoveryAvailable, setRecoveryAvailable] = useState(false)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null)
  const completionFlowRef = useRef<ReturnType<typeof createOnboardingCompletionFlow> | null>(null)
  if (!completionFlowRef.current) completionFlowRef.current = createOnboardingCompletionFlow(setCompletion)
  const persona = ONBOARDING_PERSONAS.find((p) => p.id === (mode as OnboardingPersonaId))
  // P0 nuclear: ASR must never pin Get started forever — files can finish in Settings.
  // Auth boot can still mute briefly; Ready screen shows Checking copy + Retry.
  const blocked = completion.busy || recoveryBusy || !authReady
  const readinessCopy = onboardingReadinessCopy(asrReady, aiReady)

  useEffect(() => {
    if (!completion.busy) {
      setCompletionStalled(false)
      return
    }
    const timer = window.setTimeout(() => setCompletionStalled(true), ONBOARDING_COMPLETION_STALL_MS)
    return () => window.clearTimeout(timer)
  }, [completion.busy])

  const attemptFinish = async (destination: 'answer' | 'settings'): Promise<OnboardingCompletionOutcome> => {
    if (!authReady) return 'blocked'
    return (
      (await completionFlowRef.current?.attempt(async () => {
        try {
          return await onFinish(destination)
        } catch (error) {
          const canRecover = !!recoverEncryptedProfile && isEncryptedProfileRecoveryError(error)
          setRecoveryAvailable(canRecover)
          if (canRecover) setRecoveryMessage(null)
          throw error
        }
      })) ?? 'blocked'
    )
  }

  const recoverProfileAndRetry = async (): Promise<void> => {
    if (!recoverEncryptedProfile || recoveryBusy) return
    setRecoveryBusy(true)
    setRecoveryMessage(null)
    try {
      const result = await recoverEncryptedProfile()
      if (!result.ok) {
        setRecoveryMessage(encryptedProfileRecoveryFailureMessage(result))
        return
      }
      const outcome = await attemptFinish('answer')
      if (outcome === 'completed') setRecoveryAvailable(false)
    } catch {
      setRecoveryMessage(ENCRYPTED_PROFILE_RECOVERY_UNCONFIRMED_MESSAGE)
    } finally {
      setRecoveryBusy(false)
    }
  }

  return (
    <div key="ready" className="scene-enter onboard-ready-screen flex flex-col items-center">
      <div className="ready-mark-wrap" aria-hidden="true">
        {READY_SPARKS.map((s, i) => (
          <span
            key={i}
            className="ready-spark"
            style={{ left: `calc(50% + ${s.x}px)`, top: `calc(50% + ${s.y}px)`, animationDelay: `${s.delay}ms` }}
          />
        ))}
        <MetisMark size={96} />
      </div>
      <div className="flex flex-col items-center gap-2">
        <h2 className="m-0 text-[24px] font-semibold text-[color:var(--color-ink)]">{readinessCopy.title}</h2>
        {persona && (
          <p className="fade-up m-0 text-[11px] font-medium uppercase tracking-[0.08em] text-[color:var(--color-accent-2)]">
            {persona.label} mode
          </p>
        )}
        {/* The honest empty-state — Métis's equivalent of the teardown's "restart your sessions" last
            line. Never softened into "you're good to go": nothing is captured until Listen is pressed
            AND the room has been told, which is exactly what the recording-consent checkbox back in
            personalize already committed the user to. */}
        <p className="m-0 max-w-[380px] text-[13px] leading-snug text-[color:var(--color-ink-2)]">
          {TELL_THE_ROOM_READY}
        </p>
        <p className="m-0 max-w-[380px] text-[12px] leading-snug text-[color:var(--color-ink-3)]">
          {readinessCopy.aiHint}
        </p>
        <p className="onboard-tell-quote onboard-tell-quote--echo fade-up">{TELL_THE_ROOM_QUOTE}</p>
      </div>
      {!asrReady && (
        <div className="flex w-full max-w-[360px] flex-col items-center gap-1.5">
          <p className="m-0 text-[11px] leading-snug text-[color:var(--color-ink-3)]">{asrHint}</p>
          {asrProgress != null && asrProgress > 0 && asrProgress < 1 && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-[var(--color-accent-2)]"
                style={{ width: `${Math.round(asrProgress * 100)}%` }}
              />
            </div>
          )}
          {showAsrRetry && (
            <button
              type="button"
              onClick={onRetryAsr}
              className="no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25"
            >
              Try again
            </button>
          )}
        </div>
      )}
      {!authReady && (
        <p className="m-0 max-w-[360px] text-center text-[11px] leading-snug text-[color:var(--color-ink-3)]">
          Checking your organization access before setup can finish…
        </p>
      )}
      <button
        type="button"
        onClick={() => attemptFinish('answer')}
        disabled={blocked}
        className={'onboard-cta no-drag focus-ring' + (blocked ? ' onboard-cta--muted' : '')}
      >
        {completion.busy ? 'Saving…' : 'Get started'}
      </button>
      {onOpenAiSettings && (
        <button
          type="button"
          onClick={() => attemptFinish('settings')}
          disabled={blocked}
          className="no-drag focus-ring text-[11px] text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink-2)] disabled:opacity-50"
        >
          {readinessCopy.aiAction}
        </button>
      )}
      {completion.error && (
        <p role="alert" className="m-0 max-w-[360px] text-[11px] leading-snug text-[color:var(--color-danger)]">
          {completion.error}
        </p>
      )}
      {completionStalled && (
        <div
          role="alert"
          className="flex max-w-[360px] flex-col items-center gap-2 rounded-xl border border-[var(--color-accent)]/35 bg-[var(--color-accent-soft)]/35 p-3 text-center text-[11px] leading-snug text-[color:var(--color-ink-2)]"
        >
          <p className="m-0">
            Métis is still checking whether your setup was saved. Don’t submit it again. Restart Métis to check the
            saved result.
          </p>
          <button
            type="button"
            onClick={() => void window.toto.relaunch().catch(() => {})}
            className="no-drag focus-ring rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-[11px] font-medium text-white hover:brightness-110"
          >
            Restart Métis
          </button>
        </div>
      )}
      {recoveryAvailable && recoverEncryptedProfile && (
        <div className="flex max-w-[360px] flex-col items-center gap-2 rounded-xl border border-[var(--color-accent)]/35 bg-[var(--color-accent-soft)]/35 p-3 text-[11px] leading-snug text-[color:var(--color-ink-2)]">
          <p className="m-0">
            Métis can archive the encrypted profile on this device and create a new local profile. Nothing is deleted.
          </p>
          <button
            type="button"
            onClick={() => void recoverProfileAndRetry()}
            disabled={recoveryBusy}
            className="no-drag focus-ring inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-[11px] font-medium text-white hover:brightness-110 disabled:opacity-50"
          >
            {recoveryBusy ? <InlineOrb kind="loading" /> : <KeyRound size={13} />}
            {recoveryBusy ? 'Creating new local profile…' : 'Create new local profile & retry'}
          </button>
          {recoveryMessage && (
            <p role="alert" className="m-0 text-[color:var(--color-danger)]">
              {recoveryMessage}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** Bach Aria bed. Starts on exclusive mount. Retries on first click and Next. Scene changes do not stop it. */
function useOnboardingMusic(): {
  muted: boolean
  toggleMute: () => void
  audio: () => HTMLAudioElement | null
  start: () => void
  stop: () => void
  retryIfNeeded: () => void
} {
  const [muted, setMuted] = useState(false)
  const bedRef = useRef<ReturnType<typeof createOnboardingMusicBed> | null>(null)
  const pendingRetryRef = useRef(false)

  useEffect(() => {
    // Never create the bed during render — Strict Mode double-invoke leaks a second Aria.
    if (typeof Audio !== 'undefined') {
      bedRef.current = createOnboardingMusicBed()
    }
    return () => {
      haltAllOnboardingAudio()
      bedRef.current?.stop()
      bedRef.current = null
      disposePortalAudio()
    }
  }, [])

  useEffect(() => {
    bedRef.current?.setMuted(muted)
  }, [muted])

  const start = useCallback(() => {
    const playing = bedRef.current?.start()
    void playing?.then(
      () => {
        pendingRetryRef.current = false
      },
      () => {
        pendingRetryRef.current = true
      }
    )
  }, [])

  const retryIfNeeded = useCallback(() => {
    start()
  }, [start])

  const stop = useCallback(() => {
    bedRef.current?.stop()
  }, [])

  return {
    muted,
    toggleMute: () => setMuted((m) => !m),
    audio: () => bedRef.current?.element ?? null,
    start,
    stop,
    retryIfNeeded
  }
}

export function OnboardingExperience({
  onDone,
  onOpenAiSettings,
  settings,
  patch,
  recoverEncryptedProfile,
  authReady,
  refreshSettings
}: OnboardingExperienceProps): JSX.Element {
  const settingsRef = useRef(settings)
  const manualMicRequestRef = useRef<AbortController | null>(null)
  useEffect(() => () => manualMicRequestRef.current?.abort(), [])
  settingsRef.current = settings
  const music = useOnboardingMusic()
  const heroVideoRef = useRef<HTMLVideoElement>(null)
  const playHero = (): void => {
    // Background media is optional. A synchronous decoder/playback failure must never swallow
    // the same click's scene transition (especially Act 2's user-controlled Next).
    try {
      music.start()
    } catch {
      /* continue without music */
    }
    try {
      playOnboardingVideo(heroVideoRef.current)
    } catch {
      /* continue without video */
    }
  }

  useEffect(() => {
    // FITO-185-T: do not start Goldberg until Act 1 is interactive (window focused), so music
    // cannot play over a behind-Finder void. Main showForExclusiveOnboarding focuses first.
    let started = false
    let focusFallbackId: ReturnType<typeof setTimeout> | undefined
    const kickMusic = (): void => {
      if (started) return
      started = true
      if (focusFallbackId != null) clearTimeout(focusFallbackId)
      music.start()
      playPortalOpen(music.muted)
      music.start()
    }
    const onFocus = (): void => {
      kickMusic()
    }
    if (typeof document !== 'undefined' && document.hasFocus()) {
      kickMusic()
    } else {
      window.addEventListener('focus', onFocus)
      // Headless / autoplay-policy fallback — still prefer focus when main activates exclusive.
      focusFallbackId = setTimeout(kickMusic, 2500)
    }
    // Demo/Bar/Three chunks: never compete with Act 1 lady+planet first paint.
    const warm = (): void => {
      prefetchOnboardingDemoChunks()
    }
    let idleId: number | undefined
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof w.requestIdleCallback === 'function') {
      idleId = w.requestIdleCallback(warm, { timeout: 2500 })
    } else {
      timeoutId = setTimeout(warm, 2000)
    }
    return () => {
      window.removeEventListener('focus', onFocus)
      if (focusFallbackId != null) clearTimeout(focusFallbackId)
      if (idleId != null) w.cancelIdleCallback?.(idleId)
      if (timeoutId != null) clearTimeout(timeoutId)
    }
  }, [])

  // FITO-185-L: force portal mask open on Act 1 mount immediately — a closed 120×36 slit
  // masks the lady+planet to invisible until animation completes (or stalls forever).
  useLayoutEffect(() => {
    requestOnboardingPortalOpen()
  }, [])
  const [scene, setScene] = useState<Scene>(() => (resumeSetupAtLoad() ? 'setup' : 'hero'))
  const [rows, setRows] = useState<SetupRow[]>([])
  // M2-0429: the latest permission snapshot and the real loopback self-test behind the screen row.
  const screenSetup = useScreenSetup(scene === 'setup')
  const [mode, setMode] = useState<ConversationMode>(() => seedOnboardingMode(settings))
  // Replay keeps the saved persona: only a card the user actually picks is written back at Ready.
  const modeTouchedRef = useRef(false)
  const pickMode = (id: ConversationMode): void => {
    modeTouchedRef.current = true
    setMode(id)
  }
  const [appearance, setAppearance] = useState<OverlayLayout>(() => seedOnboardingAppearance(settings))
  const [placement, setPlacement] = useState<OverlayPlacement>(() => seedOnboardingPlacement(settings))
  const [appearanceSave, setAppearanceSave] = useState<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null
  })
  const placementUserSelectedRef = useRef(false)
  const placementManaged = Boolean(settings?.managedKeys?.includes('overlayPlacement'))
  useEffect(() => {
    const next = resolveOnboardingPlacementSync({
      current: placement,
      incoming: settings?.overlayPlacement,
      userSelected: placementUserSelectedRef.current,
      managed: placementManaged
    })
    if (next) setPlacement(next)
  }, [placement, placementManaged, settings?.overlayPlacement])
  const pickAppearance = async (id: OverlayLayout): Promise<void> => {
    if (appearanceSave.busy || appearanceLocked) return
    if (!patch) {
      setAppearance(id)
      return
    }
    setAppearanceSave({ busy: true, error: null })
    try {
      const saved = await saveOnboardingAppearanceChoice(
        () => patch(appearanceSettingsPatch(id)),
        (next) => next.overlayLayout === id
      )
      if (!saved) throw new Error('appearance was not saved')
      setAppearance(id)
    } catch {
      setAppearanceSave({ busy: false, error: "Métis couldn't save this appearance. Try again." })
      return
    }
    setAppearanceSave({ busy: false, error: null })
  }
  const pickPlacement = async (id: OverlayPlacement): Promise<void> => {
    if (appearanceSave.busy || placementLocked) return
    const previousPlacement = placement
    const previousAppearance = appearance
    const nextAppearance = resolveOverlayPresentation({ layout: appearance, placement: id }).layout
    const previousPlacementWasUserSelected = placementUserSelectedRef.current
    placementUserSelectedRef.current = true
    setPlacement(id)
    setAppearance(nextAppearance)
    if (!patch) {
      return
    }
    setAppearanceSave({ busy: true, error: null })
    try {
      const saved = await persistOverlayPlacement(id, appearance, patch)
      if (!saved) throw new Error('placement was not saved')
    } catch {
      placementUserSelectedRef.current = previousPlacementWasUserSelected
      setPlacement(previousPlacement)
      setAppearance(previousAppearance)
      setAppearanceSave({ busy: false, error: "Métis couldn't save this position. Try again." })
      return
    }
    setAppearanceSave({ busy: false, error: null })
  }
  const appearanceLocked = Boolean(settings?.managedKeys?.includes('overlayLayout'))
  const screenAskManaged = Boolean(settings?.managedKeys?.includes('screenAsk'))
  const placementLocked = placementManaged
  // Recording-consent gate (CMO-QA #1). Finish is blocked until this checkbox is checked on Ready.
  const [consent, setConsent] = useState(false)
  // G56 role interview: offered after personalize only when main can open the owner's sealed interview doc.
  const interview = useInterviewAvailability()
  const [assistantsCreated, setAssistantsCreated] = useState(0)
  const [asrStatus, setAsrStatus] = useState<AsrAssetsStatus>(IDLE_ASR_STATUS)
  const [productPackageMode, setProductPackageMode] = useState<OnboardingPackageMode>('pending')
  /** Once true, Continue stays unlocked even if ASR poll returns loading. */
  const [setupAccessFailOpen, setSetupAccessFailOpen] = useState(false)
  // Lean profile: the approved cloud speech route. A rejected IPC is its own state, never a spinner.
  const cloudSpeech = useCloudSpeechCapability(
    productPackageMode === 'lean',
    JSON.stringify([
      settings?.brokerSpeech.engine,
      settings?.brokerSpeech.transport,
      settings?.cloudSttProvider,
      settings?.licenseValid,
      settings?.licenseLastValidatedAt,
      settings?.managedKeys.includes('brokerSpeech'),
      settings?.managedKeys.includes('cloudSttProvider'),
      settings?.enterpriseLive.managed,
      settings?.enterpriseLive.inferenceMode,
      settings?.enterpriseLive.summaryOnly
    ]),
    () => setSetupAccessFailOpen(true)
  )
  const cloudCapability = cloudSpeech.capability
  const cloudCheckFailed = cloudSpeech.checkFailed

  const speechPackPolicy = settings?.localSpeechPack ?? 'offered'
  const autoAsrSetup = allowsAutomaticAsrSetup(productPackageMode, speechPackPolicy)
  const speechPackManaged = speechPackPolicy === 'required'
  const cloudRow = leanCloudRow(cloudCapability, cloudCheckFailed, speechPackPolicy)
  const asrReady =
    productPackageMode === 'lean'
      ? cloudRow.state === 'ready'
      : productPackageMode === 'legacy'
        ? !speechPackAllowsEnsure(speechPackPolicy) || asrStatusIsReady(asrStatus)
        : false
  const asrRowBase =
    productPackageMode === 'lean'
      ? { state: cloudRow.state, detail: cloudRow.detail }
      : productPackageMode === 'invalid'
        ? { state: 'action' as const, detail: 'The installed package profile could not be verified.' }
        : productPackageMode === 'pending'
          ? { state: 'checking' as const, detail: 'Checking the installed package profile…' }
          : asrAssetsRowStatus(asrStatus, settings?.asrEngine)
  const asrRow =
    productPackageMode === 'legacy' && speechPackManaged
      ? { ...asrRowBase, detail: `${asrRowBase.detail} Managed by your organization.` }
      : asrRowBase
  const doneRef = useRef(false)

  useEffect(() => {
    let current = true
    const timeout = setTimeout(() => {
      if (current) setSetupAccessFailOpen(true)
    }, ASR_SETUP_FAIL_OPEN_MS)
    void window.toto
      .speechPackState()
      .then(async (snapshot) => {
        if (!current) return
        const packageMode = packageModeFromStateSnapshot(snapshot)
        setProductPackageMode(packageMode)
        if (packageMode !== 'lean') {
          if (packageMode === 'invalid') setSetupAccessFailOpen(true)
          return
        }
        setSetupAccessFailOpen(true)
      })
      .catch(() => {
        if (current) {
          setProductPackageMode('invalid')
          setSetupAccessFailOpen(true)
        }
      })
    return () => {
      current = false
      clearTimeout(timeout)
    }
  }, [])

  useEffect(() => {
    if (!autoAsrSetup) return
    let live = true
    const apply = (s: AsrAssetsStatus): void => {
      if (live) setAsrStatus(s)
    }
    void window.toto
      .asrAssetsEnsure()
      .then(apply)
      .catch((err) => apply(asrEnsureFailureStatus(err)))
    // A stalled setup must become actionable, but must not turn the final Ready action into a trap.
    const asrSetupTimeout = setTimeout(() => {
      if (!live) return
      // Slow is not failed: unlock Continue but leave asrStatus alone so the poll keeps showing the real
      // download progress. A true failure arrives through the ensure rejection or an 'error' status.
      setSetupAccessFailOpen(true)
    }, ASR_SETUP_FAIL_OPEN_MS)
    const poll = async (): Promise<void> => {
      const s = await window.toto.asrAssetsStatus().catch(() => null)
      if (!s) return
      // Never re-lock Continue: ignore non-terminal status once fail-open latched or already error.
      setAsrStatus((prev) => {
        if (prev.status === 'error' && s.status !== 'ready' && !s.ready) return prev
        if (prev.ready || prev.status === 'ready') return s.ready || s.status === 'ready' ? s : prev
        return s
      })
    }
    const interval = setInterval(() => void poll(), PERMISSIONS_POLL_MS)
    const unsub = window.toto.onImportAssetsProgress?.((d) => {
      apply({ ...d, ready: d.status === 'ready' })
    })
    return () => {
      live = false
      clearTimeout(asrSetupTimeout)
      clearInterval(interval)
      unsub?.()
    }
  }, [autoAsrSetup])
  const [restarting, setRestarting] = useState(false)
  useEffect(() => {
    if (scene !== 'setup') return
    const s = screenRowStatus(screenSetup.perms, screenSetup.check, isWindows)
    setRows((rs) => rs.map((r) => (r.key === 'screen' ? { ...r, state: s.state, detail: s.detail } : r)))
  }, [scene, screenSetup.perms, screenSetup.check])
  const tourSlotRef = useSceneHeadingFocus<HTMLDivElement>(scene)
  // P0: any post-hero scene must keep portal mask open (Example: after Next → black).
  useEffect(() => {
    if (scene === 'hero') return
    document.getElementById('act1-boot-chrome')?.remove()
    try {
      requestOnboardingPortalOpen()
    } catch {
      /* ignore */
    }
  }, [scene])

  // --- Setup scene: run the REAL checks the moment the scene mounts.
  useEffect(() => {
    if (scene !== 'setup') return
    let live = true
    const base = setupRowsForSpeechPackPolicy(productPackageMode === 'lean' ? 'offered' : speechPackPolicy).map(
      (row) => (row.key === 'asr' && productPackageMode === 'lean' ? { ...row, label: 'Cloud speech' } : row)
    )
    setRows(base)
    const set = (key: string, state: SetupRowState, detail?: string, progress?: number): void => {
      if (!live) return
      setRows((rs) => rs.map((r) => (r.key === key ? { ...r, state, detail, progress } : r)))
    }
    // Stagger the resolutions so each row visibly "lands" — but every verdict is real.
    void (async () => {
      const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      await delay(500)
      if (autoAsrSetup) {
        void window.toto
          .asrAssetsEnsure()
          .then((s) => {
            if (live) setAsrStatus(s)
          })
          .catch((err) => {
            if (!live) return
            setAsrStatus(asrEnsureFailureStatus(err))
          })
        const asrStatus =
          (await Promise.race([
            window.toto.asrAssetsStatus().catch((err) => asrEnsureFailureStatus(err)),
            new Promise<AsrAssetsStatus>((r) =>
              setTimeout(() => r(asrStatusWhileStillDownloading()), ASR_SETUP_FAIL_OPEN_MS)
            )
          ])) || asrEnsureFailureStatus()
        if (live) {
          if (asrStatus.status === 'error' || !asrStatus.ready) setSetupAccessFailOpen(true)
          setAsrStatus(asrStatus)
        }
        const asr = asrAssetsRowStatus(asrStatus, settingsRef.current?.asrEngine)
        const detail = speechPackManaged ? `${asr.detail} Managed by your organization.` : asr.detail
        set('asr', asr.state, detail, asr.progress)
      } else if (productPackageMode === 'lean') {
        const status = leanCloudRow(cloudCapability, cloudCheckFailed, speechPackPolicy)
        set('asr', status.state, status.detail)
      } else if (productPackageMode === 'invalid') {
        set('asr', 'action', 'The installed package profile could not be verified.')
      } else if (productPackageMode === 'pending') {
        set('asr', 'checking', 'Checking the installed package profile…')
      }
      await delay(450)
      set('brain', 'ready', isWindows ? 'stays on this PC' : 'stays on this Mac')
      await delay(450)
      const perms = await Promise.race([
        window.toto.getPermissions().catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), ASR_SETUP_FAIL_OPEN_MS))
      ])
      const mic = micRowStatus(perms?.microphone)
      set('mic', mic.state, mic.detail)
      await delay(350)
      // Windows has no per-app Screen Recording permission: the row is available unless a capture probe was
      // refused (then it offers Open Settings). On macOS it follows the diagnosis and the loopback self-test.
      if (live) screenSetup.setPerms(perms)
      const screenRow = screenRowStatus(perms, screenSetup.checkRef.current, isWindows)
      set('screen', screenRow.state, screenRow.detail)
      // C26 (Apple HIG): landing here only READS status. Each row says why, then its own Continue raises the
      // system prompt (MicSetupActions, ScreenSetupActions); nothing asks or opens the mic on entry.
      // AI readiness has no OS prompt to fire and no permission to live-poll — `providerReady` is
      // already a settled fact by the time this scene mounts (main seeds the embedded Cloudflare
      // credential, if any, before the first window even shows), so one staged resolution is enough.
      await delay(350)
      const ai = aiRowStatus(settings)
      set('ai', ai.state, ai.detail)
      const models = await window.toto.localModelsList().catch(() => [])
      const current = settingsRef.current
      const local = models.find((m) => m.id === current?.localLlm.modelId)
      // Observe only. Boot and an explicit Local AI opt-in own provisioning; setup must never start
      // optional multi-GB downloads while local AI is off or retry errors on every poll.
      const lm = current
        ? localModelRowStatus(
            local,
            current.localLlm.enabled,
            !current.allowedProviders || current.allowedProviders.includes('local')
          )
        : { state: 'checking' as const, detail: '' }
      set('local', lm.state, lm.detail, lm.progress)
    })()
    return () => {
      live = false
    }
  }, [scene, autoAsrSetup, productPackageMode, cloudCapability, cloudCheckFailed, speechPackManaged, speechPackPolicy])

  useEffect(() => {
    if (scene !== 'setup' || productPackageMode !== 'lean') return
    const status = leanCloudRow(cloudCapability, cloudCheckFailed, speechPackPolicy)
    setRows((current) =>
      current.map((row) =>
        row.key === 'asr' ? { ...row, label: 'Cloud speech', state: status.state, detail: status.detail } : row
      )
    )
  }, [scene, productPackageMode, cloudCapability, cloudCheckFailed, speechPackPolicy])

  // --- Live-poll while the scene stays mounted, so a grant flipped in System Settings (possibly in a
  // split view right next to this window) is reflected without the user coming back to click anything.
  useEffect(() => {
    if (scene !== 'setup') return
    let live = true
    const poll = async (): Promise<void> => {
      const perms = await window.toto.getPermissions().catch(() => null)
      const models = await window.toto.localModelsList().catch(() => [])
      const asrStatusNow = autoAsrSetup ? await window.toto.asrAssetsStatus().catch(() => null) : null
      if (!live) return
      if (asrStatusNow) setAsrStatus(asrStatusNow)
      const current = settingsRef.current
      const local = models.find((m) => m.id === current?.localLlm.modelId)
      const lm = current
        ? localModelRowStatus(
            local,
            current.localLlm.enabled,
            !current.allowedProviders || current.allowedProviders.includes('local')
          )
        : { state: 'checking' as const, detail: '' }
      const asr = asrStatusNow ? asrAssetsRowStatus(asrStatusNow, current?.asrEngine) : null
      // The screen row re-derives from this snapshot; a fresh grant mid-scene reads needs-relaunch (macOS).
      if (perms) screenSetup.setPerms(perms)
      setRows((rs) =>
        rs.map((r) => {
          if (r.key === 'asr' && asr) {
            return {
              ...r,
              state: asr.state,
              detail: speechPackManaged ? `${asr.detail} Managed by your organization.` : asr.detail,
              progress: asr.progress
            }
          }
          if (r.key === 'local') return { ...r, state: lm.state, detail: lm.detail, progress: lm.progress }
          if (!perms) return r
          if (r.key === 'mic') {
            const mic = micRowStatus(perms.microphone)
            return { ...r, state: mic.state, detail: mic.detail }
          }
          return r
        })
      )
    }
    const interval = setInterval(() => void poll(), PERMISSIONS_POLL_MS)
    const offActive = onAppActive(() => void poll()) // back from System Settings or the system alert
    const unsub = autoAsrSetup
      ? window.toto.onImportAssetsProgress?.((d) => {
          if (!live) return
          const asr = asrAssetsRowStatus({ ...d, ready: d.status === 'ready' }, settingsRef.current?.asrEngine)
          setRows((rs) =>
            rs.map((r) =>
              r.key === 'asr' ? { ...r, state: asr.state, detail: asr.detail, progress: asr.progress } : r
            )
          )
        })
      : undefined
    return () => {
      live = false
      clearInterval(interval)
      offActive()
      unsub?.()
    }
  }, [scene, settings?.localLlm.modelId, autoAsrSetup, productPackageMode, speechPackManaged])

  const retryAsr = async (): Promise<void> => {
    if (!autoAsrSetup) return
    const status = await window.toto.asrAssetsEnsure().catch((err) => asrEnsureFailureStatus(err))
    setAsrStatus(status)
    const asr = asrAssetsRowStatus(status, settingsRef.current?.asrEngine)
    setRows((rs) =>
      rs.map((r) => (r.key === 'asr' ? { ...r, state: asr.state, detail: asr.detail, progress: asr.progress } : r))
    )
  }

  const requestMic = async (): Promise<void> => {
    const perms = await requestSetupMic(manualMicRequestRef)
    const mic = micRowStatus(perms?.microphone)
    setRows((rs) => rs.map((r) => (r.key === 'mic' ? { ...r, state: mic.state, detail: mic.detail } : r)))
  }

  const restartApp = (): void => {
    setRestarting(true)
    void window.toto.relaunch().catch(() => setRestarting(false))
  }

  // Act 6 (Ready, MQA-283): this is now the narrative's actual finish — invoked from the Ready scene's
  // CTA, not personalize's Start (which now only advances to license/appearance, see sceneAfterPersonalize).
  // Returns a promise so ActReady can keep the durable save and window replacement in one retry-safe flow.
  const silenceOnboarding = (): void => {
    lockOnboardingAudio()
    haltAllOnboardingAudio()
    music.stop()
    disposePortalAudio()
  }
  // D-27/G56 skip: the same audio teardown and durable save as finish, after its own cleanup.
  const skipRef = useRef<ReturnType<typeof createOnboardingSkip> | null>(null)
  if (!skipRef.current) skipRef.current = createOnboardingSkip()
  const skip = async (): Promise<OnboardingSkipOutcome> => {
    if (doneRef.current) return 'busy'
    doneRef.current = true
    const outcome = await skipRef.current!.run({
      scene,
      consent,
      abortMic: () => manualMicRequestRef.current?.abort(),
      discardInterview: () => window.toto.onboardingInterview.discard(),
      silenceAudio: silenceOnboarding,
      complete: async () => {
        await onDone({ mode: modeTouchedRef.current ? mode : undefined, recordingConsent: true, destination: 'answer' })
      }
    })
    if (outcome !== 'skipped') doneRef.current = false
    return outcome
  }

  const finish = async (destination: 'answer' | 'settings'): Promise<boolean> => {
    if (doneRef.current || !canMarkOnboardingDone({ scene, asrReady, consent })) return false
    doneRef.current = true
    try {
      lockOnboardingAudio()
      haltAllOnboardingAudio()
      music.stop()
      disposePortalAudio()
      await closeOnboardingPortal(music.muted, prefersReducedMotion())
      playBarLand(music.muted)
      requestBarLand()
      await onDone({ mode: modeTouchedRef.current ? mode : undefined, recordingConsent: true, destination })
      return true
    } catch (error) {
      doneRef.current = false
      document.querySelector('.onboard-stage')?.classList.remove('onboard-stage--portal-close')
      // A rejected durable save must visibly reopen the same Ready screen. Removing close alone can
      // leave the portal mask at its collapsed rest state, which reads as a frozen final step.
      requestOnboardingPortalOpen()
      throw error
    }
  }

  const { scanDone, allReady } = summarizeSetupRows(rows)
  // 'blocked' counts here for the same reason 'action' does — it was one of those states before it got
  // its own name, and Continue must not go primary while the mic is still denied. The AI row is
  // deliberately excluded: transcription works without AI. A managed licence or personal provider
  // can be connected after setup, so AI never blocks Continue the way transcription assets do.
  const needsPerms = rows.some(
    (r) =>
      (r.key === 'mic' || r.key === 'screen') &&
      (r.state === 'action' || r.state === 'blocked' || r.state === 'restart')
  )
  const asrBlocksContinue = setupAsrBlocksContinue(rows, asrStatus, setupAccessFailOpen)

  return (
    <>
      {/* FITO-185-P: keep lady bed through problem/reveal — unmounting on Next killed atmosphere. */}
      {(scene === 'hero' || scene === 'problem' || scene === 'reveal') && (
        <OnboardingHeroVideo videoRef={heroVideoRef} />
      )}
      <div
        className="onboard-root relative z-10 flex h-full w-full select-none flex-col items-center overflow-hidden px-10 text-center"
        onPointerDown={music.start}
      >
        {shouldMountKineticGrid(scene) && <KineticGrid />}
        <button
          type="button"
          className="onboard-mute no-drag focus-ring"
          aria-label={music.muted ? 'Unmute music' : 'Mute music'}
          aria-pressed={music.muted}
          onClick={music.toggleMute}
        >
          {music.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <OnboardingWindowControls />
        {canSkipOnboarding({ scene, consent }) && <OnboardingSkip onConfirm={skip} />}
        <div className="onboard-tour-chrome flex h-9 shrink-0 items-center justify-center pt-3">
          <ActProgress scene={scene} />
        </div>
        <div ref={tourSlotRef} className="onboard-tour-slot flex min-h-0 w-full flex-1 flex-col items-center gap-6">
          {scene === 'hero' && (
            <HeroWelcome
              onShowMe={() => {
                setScene('problem') // feature 003: the story and demo are optional and rejoin at Sign in
                playHero()
              }}
              onBegin={() => {
                // P0: paint the next scene FIRST — never wait on music/video/portal (after Next → black/Loading).
                setScene(sceneAfterHero())
                try {
                  music.start()
                } catch {
                  /* ignore */
                }
                try {
                  playOnboardingVideo(heroVideoRef.current)
                } catch {
                  /* ignore */
                }
                try {
                  requestOnboardingPortalOpen()
                } catch {
                  /* ignore */
                }
              }}
            />
          )}

          {scene === 'problem' && (
            <div key="problem" className="onboard-post-lady flex flex-col items-center gap-8">
              <div
                role="group"
                aria-label={PROBLEM_STORY.join(' ')}
                data-onboard-focus
                className="scene-enter flex max-w-[420px] flex-col gap-3 text-left"
              >
                {PROBLEM_STORY.map((line) => (
                  <p
                    key={line}
                    className="m-0 text-[22px] font-medium leading-snug text-[color:var(--color-ink)]"
                    style={{ opacity: 1 }}
                  >
                    {line}
                  </p>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  playHero()
                  setScene('reveal')
                }}
                className="onboard-cta no-drag focus-ring"
              >
                Continue
              </button>
            </div>
          )}

          {scene === 'reveal' && (
            <Suspense
              fallback={
                <div className="flex flex-col items-center gap-6">
                  <p className="m-0 text-[22px] font-semibold text-[color:var(--color-ink)]">See Métis in action</p>
                  <button
                    type="button"
                    className="onboard-cta no-drag focus-ring"
                    onClick={() => setScene(sceneAfterReveal())}
                  >
                    Continue
                  </button>
                </div>
              }
            >
              <OnboardingDemoScene
                mode={mode}
                onSetMode={pickMode}
                onContinue={() => {
                  playHero()
                  setScene(sceneAfterReveal())
                }}
                onPlayVideo={() => playHero()}
              />
            </Suspense>
          )}

          {scene === 'signin' && settings && patch && (
            <OnboardingSignInScene settings={settings} patch={patch} refresh={refreshSettings ?? (() => patch({}))} onContinue={() => setScene(sceneAfterSignIn())} />
          )}

          {scene === 'setup' && (
            <div key="setup" className="scene-enter flex flex-col items-center gap-6">
              <h2 className="m-0 text-[22px] font-semibold text-[color:var(--color-ink)]">Your setup</h2>
              <div className="flex w-full max-w-[440px] flex-col gap-2">
                {rows.map((r, i) => (
                  <div
                    key={r.key}
                    className="glass-strong fade-up flex items-start gap-3 rounded-[12px] px-3.5 py-2.5 text-left"
                    style={{ animationDelay: `${i * 70}ms`, animationFillMode: 'backwards' }}
                  >
                    <r.icon size={16} className="mt-0.5 shrink-0 text-[color:var(--color-ink-2)]" />
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-[13px] text-[color:var(--color-ink)]">{r.label}</p>
                      {r.detail && <p className="m-0 text-[11px] text-[color:var(--color-ink-3)]">{r.detail}</p>}
                      {(r.key === 'local' || r.key === 'asr') && r.progress != null && (
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-[var(--color-accent-2)]"
                            style={{ width: `${Math.round(r.progress * 100)}%` }}
                          />
                        </div>
                      )}
                      {r.key === 'local' && r.state === 'action' && r.progress == null && (
                        <div className="mt-1.5">
                          <button
                            type="button"
                            onClick={() => void window.toto.localModelsEnsure().catch(() => {})}
                            className="no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25"
                          >
                            Retry
                          </button>
                        </div>
                      )}
                      {/* Why-before-prompt: shown before the button that triggers the OS dialog / deep link, not
                      after — so the user knows what they're being asked for before they're asked. */}
                      {r.key === 'asr' && productPackageMode === 'legacy' && asrRowNeedsRetry(r) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                            Transcription files download when you first set up Métis. Check your connection.
                          </span>
                          <button
                            type="button"
                            onClick={() => void retryAsr()}
                            className="no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25"
                          >
                            Try again
                          </button>
                        </div>
                      )}
                      {r.key === 'asr' && productPackageMode === 'lean' && cloudCheckFailed && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => cloudSpeech.refresh(true)}
                            className="no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25"
                          >
                            Try Again
                          </button>
                        </div>
                      )}
                      {r.key === 'asr' && productPackageMode === 'legacy' && asrRowNeedsRepair(r) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                            Reinstall Métis with the official installer, then reopen it.
                          </span>
                          <button
                            type="button"
                            onClick={() => void window.toto.quit()}
                            className="no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25"
                          >
                            Quit Métis
                          </button>
                        </div>
                      )}
                      {r.key === 'mic' && <MicSetupActions state={r.state} onContinue={() => void requestMic()} />}
                      {r.key === 'screen' && (r.state === 'action' || r.state === 'blocked') && (
                        <ScreenSetupActions
                          perms={screenSetup.perms}
                          check={screenSetup.check}
                          onRequest={() => void screenSetup.request()}
                          onRecheck={screenSetup.recheck}
                        />
                      )}
                      {r.key === 'screen' && r.state === 'restart' && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span className="text-[11px] leading-snug text-[color:var(--color-accent-2)]">
                            Granted. macOS turns it on when Métis relaunches.
                          </span>
                          <button
                            type="button"
                            onClick={restartApp}
                            disabled={restarting}
                            className="no-drag focus-ring rounded-full bg-[var(--color-accent)] px-2.5 py-1 text-[11px] font-semibold text-white hover:brightness-110 disabled:opacity-60"
                          >
                            {restarting ? 'Relaunching…' : 'Relaunch'}
                          </button>
                        </div>
                      )}
                      {/* Opt-out toggle framed as competence (Act 3 brief): screenAsk is a REAL, on-by-default
                      setting (ipc.ts) — never invented for this scene — so it's shown as "already on,
                      your call" rather than a setup step. Independent of the permission grant above: the
                      toggle flips the app's intent to ask, whether or not the OS has said yes yet. */}
                      {r.key === 'screen' && settings && patch && (
                        <>
                          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-white/10 pt-1.5">
                            <span className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                              Let Métis see your screen when you ask (on by default, your call).
                            </span>
                            <MiniToggle
                              on={settings.screenAsk}
                              disabled={screenAskManaged}
                              onChange={(v) => void patch({ screenAsk: v }).catch(() => {})}
                              label="Let Métis see your screen when you ask"
                            />
                          </div>
                          {screenAskManaged && (
                            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                              Managed by your organization.
                            </p>
                          )}
                        </>
                      )}
                      {r.key === 'ai' && r.state === 'action' && (
                        <p className="mt-1 text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                          Transcription works without an AI connection. Activate Métis Identity in Settings → Identity
                          for automatic summaries and answers, or connect your own AI provider in Settings → AI.
                        </p>
                      )}
                      {r.key === 'ai' && r.state === 'ready' && (
                        <p className="mt-1 text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                          Add your own provider key anytime in Settings (optional, never required).
                        </p>
                      )}
                    </div>
                    {(r.state === 'checking' || r.state === 'loading') && (
                      <span className="mt-0.5 shrink-0">
                        <InlineOrb kind="loading" percent={setupRowLoadingPercent(r.progress)} />
                      </span>
                    )}
                    {r.state === 'ready' && (
                      <Check size={16} className="mt-0.5 shrink-0 text-[var(--color-accent-2)]" />
                    )}
                    {r.state === 'action' && (
                      <span className="mt-0.5 shrink-0 text-[11px] font-medium text-[color:var(--color-ink-2)]">
                        needed
                      </span>
                    )}
                    {r.state === 'blocked' && (
                      <span className="mt-0.5 shrink-0 text-[11px] font-medium text-[color:var(--color-ink-2)]">
                        blocked
                      </span>
                    )}
                    {r.state === 'restart' && (
                      <span className="mt-0.5 shrink-0 text-[11px] font-medium text-[color:var(--color-accent-2)]">
                        restart
                      </span>
                    )}
                  </div>
                ))}
              </div>
              {allReady && (
                <p className="fade-up m-0 text-[14px] font-medium text-[color:var(--color-ink)]">
                  Everything’s ready. Nothing to configure.
                </p>
              )}
              {/* Honest caveats, true once scanning settles regardless of allReady; the second is the owner's reporting
              disclosure (informational, no checkbox: reporting has no user opt-out). */}
              {scanDone && (
                <p className="fade-up m-0 max-w-[360px] text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                  Métis only starts listening when you press Listen and tell the room. Nothing is captured before that.
                </p>
              )}
              <OperatorReportingCaption settings={settings} visible={scanDone} />
              {asrBlocksContinue && scanDone && (
                <p className="fade-up m-0 max-w-[360px] text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                  Transcription files are still finishing in the background. You can Continue now and finish them in
                  Settings.
                </p>
              )}
              <div className="flex flex-col items-center gap-4">
                <TellTheRoomCard consent={consent} onConsent={setConsent} />
                <button
                  type="button"
                  // Feature 003: setup carries the "Tell the room" consent and advances to where Métis sits.
                  onClick={() => {
                    // P0 nuclear: never block Continue on ASR/access — rows stay informational; consent is required.
                    playHero()
                    setScene(sceneAfterSetup())
                  }}
                  disabled={!consent}
                  className={'onboard-cta no-drag focus-ring' + (consent ? '' : ' onboard-cta--muted')}
                >
                  {setupContinueLabel(needsPerms)}
                </button>
              </div>
            </div>
          )}

          {scene === 'personalize' && (
            <div key="personalize" className="scene-enter onboard-act4 flex flex-col items-center">
              <div className="onboard-act4-heading flex flex-col items-center gap-2">
                <p className="onboard-act4-kicker">Last one</p>
                <h2 className="onboard-act4-title">How should Métis show up?</h2>
                <p className="onboard-act4-lead">
                  One pick shapes how it listens and what it says next. Change it anytime in Settings.
                </p>
              </div>
              <div className="onboard-persona-row">
                {/* Act 4 persona cards: see ONBOARDING-FLOW.md "Component notes". */}
                {ONBOARDING_PERSONAS.map((p) => {
                  const Icon = PERSONA_ICONS[p.id]
                  const selected = mode === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => pickMode(p.id)}
                      className={'onboard-persona no-drag focus-ring' + (selected ? ' is-selected' : '')}
                    >
                      {selected && <span key={mode} aria-hidden="true" className="persona-select-ring" />}
                      <div className="flex items-center gap-1.5">
                        <Icon size={13} className="text-[color:var(--color-ink)]" />
                        <p className="onboard-persona-label">{p.label}</p>
                      </div>
                      <p className="onboard-persona-vibe">{p.vibe}</p>
                      <p className="onboard-persona-changes">{p.changes}</p>
                    </button>
                  )
                })}
              </div>
              <div className="flex flex-col items-center gap-4">
                <TellTheRoomCard consent={consent} onConsent={setConsent} />
                <button
                  type="button"
                  // Advances to license (only if enabled) or Ready. See onboarding-flow.ts.
                  onClick={() => {
                    playHero()
                    setScene(sceneAfterPersonalize(settings?.licenseGateEnabled, interview.available))
                  }}
                  disabled={!consent}
                  className={'onboard-cta no-drag focus-ring' + (consent ? '' : ' onboard-cta--muted')}
                >
                  Continue
                </button>
              </div>
            </div>
          )}

          {/* Act 5 (MQA-281/282), re-pointed after personalize by Act 6 (MQA-283) — skipped ENTIRELY when
          settings.licenseGateEnabled is false (the default): personalize's Continue button above only
          ever routes here when that setting is already true, so a normal user (licensing off) never
          sees this scene render, not even for a frame. */}
          {scene === 'interview' && interview.view && (
            <OnboardingInterviewScene
              initial={interview.view}
              onContinue={(created) => {
                playHero()
                setAssistantsCreated(created)
                setScene(sceneAfterInterview(settings?.licenseGateEnabled))
              }}
            />
          )}

          {scene === 'license' && (
            <ActLicense
              settings={settings}
              onContinue={() => {
                playHero()
                setScene(sceneAfterLicense())
              }}
            />
          )}

          {scene === 'appearance' && (
            <div
              key="appearance"
              className="onboard-appearance-scroll flex min-h-0 w-full flex-col items-center overflow-y-auto px-1 py-4"
            >
              <OnboardingAppearance
                value={appearance}
                locked={appearanceLocked}
                placement={placement}
                placementLocked={placementLocked}
                saving={appearanceSave.busy}
                error={appearanceSave.error}
                onChange={(id) => void pickAppearance(id)}
                onPlacementChange={(id) => void pickPlacement(id)}
                onContinue={() => {
                  playHero()
                  setScene(sceneAfterAppearance(settings?.licenseGateEnabled))
                }}
              />
            </div>
          )}

          {scene === 'ready' && (
            <ActReady
              mode={mode}
              onFinish={finish}
              onOpenAiSettings={onOpenAiSettings}
              asrReady={asrReady}
              aiReady={settings?.providerReady === true}
              asrHint={asrRow.detail}
              asrProgress={asrRow.progress}
              showAsrRetry={asrRowNeedsRetry(asrRow)}
              onRetryAsr={() => void retryAsr()}
              recoverEncryptedProfile={recoverEncryptedProfile}
              authReady={authReady}
            />
          )}
          {scene === 'ready' && assistantsCreated > 0 && (
            <p className="onboard-setup-note">Setting up your assistants doesn’t count toward your usage.</p>
          )}
        </div>
      </div>
    </>
  )
}

export function OnboardingV2({
  settings,
  recoverEncryptedProfile,
  patch,
  onOpenAiSettings,
  onDone,
  authReady,
  refreshSettings
}: {
  settings: PublicSettings
  saveKey?: (provider: ProviderId, k: string) => Promise<void>
  recoverEncryptedProfile?: () => Promise<ProfileRecoveryResult>
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  onOpenAiSettings?: () => void
  onDone: () => void
  authReady: boolean
  refreshSettings?: () => Promise<unknown> | void
}): JSX.Element {
  return (
    <OnboardingExperience
      refreshSettings={refreshSettings}
      settings={settings}
      patch={patch}
      recoverEncryptedProfile={recoverEncryptedProfile}
      onOpenAiSettings={onOpenAiSettings}
      authReady={authReady}
      onDone={async ({ mode, recordingConsent, destination }) => {
        lockOnboardingAudio()
        haltAllOnboardingAudio()
        await persistOnboardingCompletion({
          settingsPatch: {
            ...(mode ? { mode } : {}),
            recordingConsent,
            onboardingDone: true,
            onboardingDoneAt: Date.now()
          },
          patch,
          onCompleted: onDone
        })
        // G56: the first finish or skip starts normal allowance; main sets it once and a replay never moves it.
        void window.toto.onboardingInterview?.setupEnded().catch(() => undefined)
        // This is deliberately after the awaited invoke above. `onboardingExit` rebuilds the window,
        // so issuing it before the response is received recreates the exact Act 6 Saving freeze.
        window.toto.onboardingExit(destination)
      }}
    />
  )
}
