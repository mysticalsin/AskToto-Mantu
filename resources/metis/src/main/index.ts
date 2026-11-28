import {
  app,
  BrowserWindow,
  crashReporter,
  globalShortcut,
  ipcMain,
  screen,
  desktopCapturer,
  session,
  shell,
  dialog,
  Tray,
  Menu,
  nativeImage,
  protocol,
  net,
  Notification,
  clipboard,
  powerSaveBlocker,
  powerMonitor,
  systemPreferences
} from 'electron'
import { join, dirname, resolve } from 'node:path'
import {
  readFileSync,
  existsSync,
  writeFileSync,
  readdirSync,
  createReadStream,
  statSync,
  renameSync,
  rmdirSync,
  mkdirSync,
  copyFileSync
} from 'node:fs'

// DevTools stay reachable only where dev-env permits them; packaged builds ignore ASKTOTO_DEVTOOLS.
const DEVTOOLS_ENABLED = devToolsEnabled()
import { pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { bindReadinessThenNavigate } from './renderer-readiness'
import { bindAct1DomProbe } from './act1-dom-probe'
import {
  createRevealController,
  legacyRevealWindow,
  revealLegacyEnabled as revealLegacyFlagEnabled,
  type PresenterState,
  type RevealReason
} from './lifecycle/reveal'
import { captureActiveForDownloads as captureActiveForDownloadsState, captureActiveForWindowRestart as captureActiveForWindowRestartState } from './lifecycle/window-restart'
import {
  acceptLiveSpeakerTransition as acceptMeetingPhaseTransition,
  bindMeetingPhaseRuntime,
  type MeetingPhaseTransitionDeps
} from './lifecycle/meeting-phase-wiring'
import { registerMeetingPhaseIpc } from './ipc/meeting-phase-ipc'
import { InputSessionLifecycleController } from './lifecycle/input-session-lifecycle-controller'
import { loadDotEnv } from './dotenv'
import { operatorVisionModel } from '@shared/operator-vision'
import { createMainTranscriptSaveReceipts, type TranscriptSaveSideEffect } from './features/meetings/main-save-receipts'
import { installInputMicPermissionHandlers } from './input-mic-permissions'
import { MeetingMicCaptureAuthority } from './meeting-mic-capture-authority'
import { MEETING_START_ACTION, MeetingStartActivationAuthority } from './meeting-start-activation-authority'
import { CommandMicActivationAuthority, commandMicOwner } from './command-mic-activation-authority'
import { CommandSpeechCapture } from './command-speech-capture'
import { InputSessionStopRequestSchema } from '@shared/input-session'
import {
  IPC,
  LiveMeetingStartedAtSchema,
  DiscardSavedTranscriptPayloadSchema,
  CommandSpeechStartSchema,
  CommandSpeechFrameSchema,
  CommandSpeechFinishSchema,
  CommandSpeechCancelSchema,
  AskStartSchema,
  SetApiKeyPayloadSchema,
  ClearApiKeyPayloadSchema,
  TestApiKeyPayloadSchema,
  McpTestConnectionPayloadSchema,
  McpSaveConnectionPayloadSchema,
  McpDisconnectPayloadSchema,
  McpPushPayloadSchema,
  McpConnectionKindSchema,
  TimeSavedRecordPayloadSchema,
  OutlookDraftPayloadSchema,
  OutlookEventPayloadSchema,
  type McpConnection,
  type McpConnectionKind,
  LicenseActivatePayloadSchema,
  MemberActivatePayloadSchema,
  LicenseConfigPayloadSchema,
  ImportDecoderChunkSchema,
  ImportDecoderCompleteSchema,
  ImportDecoderFailedSchema,
  LocalPrewarmPayloadSchema,
  ProviderIdSchema,
  DEFAULT_SHORTCUTS,
  ASK_MEMORY_IDLE_MS,
  type HotkeyAction,
  type ShortcutFailure,
  type PublicSettings,
  type Settings,
  type AskStart,
  type ImportAssetsProgress,
  type ListeningStatePayload,
  type ScreenContextResult,
  type DiagnosticsExportResult,
  ScreenCaptureCheckPayloadSchema,
  MetisCommandConfirmationSchema,
  RendererCrashContextSchema,
  type RendererCrashContext
} from '@shared/ipc'
import {
  bindExclusiveMainWindow,
  profileNameFromSettings,
  SIGN_IN_TO_ENABLE,
  skippedSeatOnboardingCompletionPatch
} from '@shared/sso-onboarding'
import {
  getSettings,
  leaseSettingsMtimes,
  releaseSettingsMtimeLease,
  setSettings,
  getLockedKeys,
  getAllowedProviders,
  getEgressAllowlist,
  getEnvKeyProviders,
  getApiKey,
  setApiKey,
  testApiKey,
  hasApiKey,
  hasKeysMap,
  archiveEncryptedProfile,
  listDustAgents,
  dustSelectedAgentVision,
  recordMeetingSummarized,
  getAdminLocalSpeechPackPolicy,
  getLocalModelProvisioningIdentity,
  readSettingsAtAuthorityBoundary,
  getSonioxApiKey,
  setSonioxApiKey,
  clearSonioxApiKey,
  migrateSettingsFileOnBoot
} from './store'
import { encryptionView, localKeystoreEnabled } from './secrets'
import { createStream } from './llm'
import { cappedNotice } from './llm/capped-notice'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import { NO_SCREEN_TEXT_MESSAGE, visionSwitchAdvice as visionAdviceText } from './vision-advice'
import { isProxyOperatorFault, isTransient, nextBackoff, stripProxyFaultMarker } from './llm/retry'
import { classifyExhaustion, type ExhaustionSignal } from './llm/exhaustion'
import { isBudgetExhausted, resetHeadroom } from './llm/usage-headroom'
import {
  isAuthFailure,
  isCoolingDown,
  recordAuthFailure,
  recordExhausted,
  recordRateLimited,
  recordSuccess,
  resetProviderHealth,
  unhealthyProviders
} from './llm/provider-health'
import { markCliConnected, restoreCliLimits, withParkReason } from './llm/provider-park'

/** Wave 2 — session-scoped last successful failover hop for the one-shot UI chip. Never persisted. */
let lastFailoverNotice: { from: string; to: string; at: number; reason: string } | null = null
export function peekLastFailoverNotice(): typeof lastFailoverNotice {
  return lastFailoverNotice
}
export function dismissLastFailoverNotice(): void {
  lastFailoverNotice = null
}
import * as localRuntime from './llm/local-runtime'
import {
  localEligibleFor,
  localFallbackEligibleFor,
  localAnswerFloorEligibleFor,
  localBaseReady,
  setLocalModelGate,
  localPrewarmEligible,
  localVisionPrivacyRequired,
  localPrimaryEligibleFor,
  pickPrimaryProvider,
  allowCrossProviderFailover,
  resolveRoutingMode
} from './llm/local-routing'
import {
  CLI_PROVIDER_IDS,
  isCliProviderId,
  isDustChatForbidden,
  nextAskRoute,
  nextLastClickedCli,
  pickWorkingCliPrimary,
  portalFundedCloudflareModel,
  workingCliOrder
} from '@shared/ask-routing'
import {
  getActiveModelPolicy,
  getSpeechPolicyAuthorityStatus,
  modelPolicyCapabilitiesForSettings,
  narrowAllowedForCapability,
  resolveLocalSpeechPackPolicy,
  resolveManagedModel
} from './model-policy-client'
import { localModelAllowedByPolicy } from '@shared/model-policy'
import { ensureLocalRuntimeStarted, prewarmLocal } from './llm/local'
import { registerWriteupIpc } from './ipc/writeup'
import { registerDustLoginCancelIpc } from './ipc/dust-login-cancel-ipc'
import * as fmRuntime from './llm/fm-runtime'
import { macStallWatchCommand } from './mac-helper'
import { diagnosticsIdentity, ocrCapture, screenOcr, type OcrCopy } from './features/screen-ocr/host'
import * as screenPerm from './capture-permissions/screen-permission-runtime'
import { isOrphanScreenSourcesRejection } from './capture-permissions/loopback-grant'
import { registerScreenPermissionIpc } from './ipc/screen-permission-ipc'
import { applyLoginItem, registerSettingsSystemIpc } from './ipc/settings-system-ipc'
import { notifyImportComplete, quietActionForAsk, showQuietNotification } from './quiet-output'
import { QUIET_IPC } from '@shared/quiet-ipc'
import { claimStartup } from './lifecycle/startup-gate'
import { chromiumProfilePath } from './lifecycle/profile-path'
import { startupDiagnostics } from './lifecycle/startup-reason'
import { reconcileLoginItem } from './lifecycle/login-item-reconcile'
import { registerHistoryTraceIpc } from './ipc/history-trace-ipc'
import { configureSidecarRegistry, createSidecarRegistry } from './infra/process/registry'
import { runBootSidecarReaper } from './infra/process/reaper'
import { startAvailableMemorySampler } from './infra/scheduler/memory-sampler'
import { personNameForMeeting, spokenSpeakerName } from '@shared/speaker-names'
import {
  createSpeakerId,
  speakerModelLocations,
  speakerModelPath,
  type SpeakerEnrollmentSnapshot,
  type SpeakerId,
  type SpeakerLabel
} from './speaker-id'
import { releaseSpeakerEmbedding, killSpeakerEmbeddingHostForQuit, speakerEmbeddingIsWarm } from './speaker-embedding-client'
import {
  ensurePinnedSpeakerModel,
  speakerPrepareRetryAt as nextSpeakerPrepareRetry,
  type SpeakerModelFetch
} from './speaker-model'
import {
  clampAxis,
  clampHeight as islandClampHeight,
  isReachable as islandIsReachable,
  recenterXForWidth,
  refitToDisplay as islandRefitToDisplay,
  exclusiveOnboardingBounds,
  clampOnboardingToWorkArea,
  onboardingNativeBoundsCover,
  exclusiveMayUseSimpleFullScreen,
  exclusiveOsFullscreenAllowed,
  EXCLUSIVE_ONBOARDING_BACKGROUND,
  firstPaintOverlayBounds,
  overlayWindowChrome,
  OVERLAY_TRANSPARENT_BACKGROUND,
  hoverRestTop,
  hoverWatchRestRect,
  overlayRestSize,
  overlayPlacementPosition,
  rightEdgeParkLayout,
  rightEdgeSurfaceState,
  rightAnchoredParkPosition,
  resolveOverlayPlacement,
  parkAfterExclusiveOnboarding,
  parkedHoverReanchor,
  hideParkWindowOpacity,
  settingsOpenRect,
  shouldIgnoreResizeWhilePeekResting,
  shouldParkHoverRestAfterLeavingSurface,
  topClamp
} from './island/geometry'
import { circleRestActive, circleRestAt, createUserAnchor, resizeTopY, resolveDragBounds } from './island/orb-placement'
import { createOrbDrag } from './island/orb-drag'
import { observeExclusiveBounds } from './island/exclusive-bounds-repair'
import {
  applyRestChrome,
  applySettingsSurfaceChrome,
  fitSettingsSurface,
  openOverlaySettingsSurface,
  revealOverlaySurface,
  skipUnchangedChrome
} from './island/overlay-surface'
import { createOverlayRevealLog, type OverlayTransitionCause } from './island/overlay-reveal-log'
import { OVERLAY_REST_BACKGROUND, SETTINGS_WINDOW_MIN, settingsContentHeight } from '@shared/settings-bounds'
import { ONBOARDING_AUDIO_LOCK_EVENT } from '@shared/onboarding-audio'
import { createRightEdgeAnchors } from './island/right-edge-anchor'
import { createRightEdgeSession } from './island/right-edge-session'
import type { RightEdgeSurfaceState } from '@shared/right-edge-state'
import { registerRightEdgeIpc } from './ipc/right-edge-ipc'
import {
  CURSOR_WATCH_INTERVAL_MS,
  CURSOR_WATCH_SETTINGS_TTL_MS,
  OVERLAY_LEAVE_PARK_MS,
  RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS,
  cursorRevealDwellMs,
  cursorWatchSchedule,
  decideCursorWatch,
  overlayWatchStep,
  pointInRect,
  shouldWatchOverlayCursor
} from './island/cursor-watch'
import { linuxCursorLatest, linuxCursorPoke, overlayCursorPoint } from './island/x11-cursor'
import { pinWindowOnAllWorkspaces } from './overlay-workspace-pinning'
import { installLinkPolicy } from './features/links'
import { createOverlayReconciler } from './features/overlay-state'
import { applyOverlayChrome, readOverlayChrome } from './features/overlay-state/overlay-state'
import { getDisplayMetrics, registerDisplayMetricsInvalidation } from './island/metrics'
import { clampToDisplayBounds, containOnOneDisplay, displayTarget, followDisplayTarget } from './display-target-runtime'
import {
  ASK_REVEAL_MIN_HEIGHT_PX,
  BAR_IDLE_HEIGHT_PX,
  askRevealHeight,
  isIncompleteAskReveal,
  isSettingsTallHeight,
  overlayActivateOpensSettings,
  overlayAllowsHugWidth,
  overlayAllowsMinimize,
  overlayHugNextWidth,
  overlayRevealedContentHeight,
  overlaySurfaceSettingsChanged,
  overlayUsesHover,
  parseOverlayLayout,
  rememberBarContentHeight,
  type OverlayLayout
} from '@shared/overlay-chrome'
import { minimizedCircleRestBounds, overlayRestReportedHeight, parseOverlayOrbStyle } from '@shared/overlay-orb'
import { parseOverlayPlacement, type OverlayPlacement } from '@shared/overlay-placement'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'

// --- Speaker session ownership (Task 7-P2b) ---

// Lazy Speaker Intelligence: building it probes sherpa + the embedding model, so defer until a session needs it.
let speakerIdInstance: SpeakerId | null = null
function getSpeakerId(): SpeakerId {
  if (!speakerIdInstance) {
    speakerIdInstance = createSpeakerId({ canSaveVoiceprints: () => getSettings().speakerId.saveVoiceprints })
  }
  return speakerIdInstance
}

type LiveSpeakerReceipt = {
  key: string
  closedAt?: number
  savedFile?: string
}

type ImportSpeakerOwner = {
  attemptId: number
  key: string
}

const LIVE_SPEAKER_RECEIPT_TTL_MS = 30 * 60_000
let speechPackCaptureRevision = 0
let liveSpeakerStartedAtHighWater = 0
const liveSpeakerReceipts = new Map<number, LiveSpeakerReceipt>()
const importSpeakerOwners = new Map<string, ImportSpeakerOwner>()

function warnSpeakerFailure(message: string, error: unknown): void {
  mainLog.warn(`[speaker-id] ${message}`, error instanceof Error ? error.message : String(error))
}

function disposeSpeakerKey(key: string): void {
  try {
    speakerIdInstance?.disposeSession(key)
  } catch (error) {
    warnSpeakerFailure('session disposal failed', error)
  }
}

function cleanupExpiredLiveSpeakerReceipts(): void {
  const now = Date.now()
  for (const [startedAt, receipt] of liveSpeakerReceipts) {
    if (receipt.closedAt === undefined || now - receipt.closedAt <= LIVE_SPEAKER_RECEIPT_TTL_MS) continue
    liveSpeakerReceipts.delete(startedAt)
    disposeSpeakerKey(receipt.key)
  }
}

function completeLiveSpeakerReceipt(startedAt: number): void {
  const receipt = liveSpeakerReceipts.get(startedAt)
  if (!receipt || receipt.closedAt === undefined || !receipt.savedFile) return

  // Delete before any fallible work: duplicate saves/stops cannot replay the capability or snapshot a replacement.
  // snapshotSession flushes the qualified operator buffer only under the save-voiceprints opt-in (speaker-id.ts).
  liveSpeakerReceipts.delete(startedAt)
  let snapshot: SpeakerEnrollmentSnapshot | null = null
  try {
    if (speakerIdProcessingEnabled()) snapshot = speakerIdInstance?.snapshotSession(receipt.key) ?? null
    else disposeSpeakerKey(receipt.key)
  } catch (error) {
    warnSpeakerFailure('session snapshot failed', error)
    disposeSpeakerKey(receipt.key)
  }

  const savedFile = receipt.savedFile
  void backfillSpeakerNames(savedFile, snapshot ?? undefined)
    .then((r) => r.pending && retryWhileTranscriptPending(() => backfillSpeakerNames(savedFile)))
    .catch((error) => {
      warnSpeakerFailure('post-save speaker backfill failed', error)
    })
}

function closeLiveSpeakerReceipt(startedAt: number): void {
  cleanupExpiredLiveSpeakerReceipts()
  const receipt = liveSpeakerReceipts.get(startedAt)
  if (!receipt || receipt.closedAt !== undefined) return
  receipt.closedAt = Date.now()
  completeLiveSpeakerReceipt(startedAt)
}

/** Record only a path returned by saveMeeting. True means the save belongs to an admitted receipt, even
 *  when it is a duplicate; every matched active save must defer name backfill until the exact close. */
function recordLiveSpeakerSave(startedAt: number, file: string): boolean {
  cleanupExpiredLiveSpeakerReceipts()
  const receipt = liveSpeakerReceipts.get(startedAt)
  if (!receipt) return false
  if (!receipt.savedFile) receipt.savedFile = file
  completeLiveSpeakerReceipt(startedAt)
  return true
}

function admitLiveSpeakerSession(startedAt: number): void {
  if (!speakerIdProcessingEnabled()) return
  const key = `live:${startedAt}`
  try {
    if (getSpeakerId().createSession(key)) liveSpeakerReceipts.set(startedAt, { key })
  } catch (error) {
    warnSpeakerFailure('live session admission failed', error)
  }
}

function meetingPhaseTransitionDeps(): MeetingPhaseTransitionDeps {
  return {
    isClosing: () => inputSessionAuthority.isClosing,
    powerHooksReady: () => inputPowerLifecycleHooksReady,
    hasMeetingReservation: () => inputSessionAuthority.hasMeetingReservation,
    meetingStartedAt: () => inputSessionAuthority.meetingStartedAt,
    reserveMeeting: (startedAt) => inputSessionAuthority.reserveMeeting(startedAt),
    releaseMeeting: (startedAt, options) => inputSessionAuthority.releaseMeeting(startedAt, options),
    hardStopMeetingCapture: (reason) => hardStopMeetingCapture(reason),
    bumpContextRevision: () => { inputSessionContextRevision += 1 },
    setCaptureOwnerWebContentsId: (id) => { meetingCaptureOwnerWebContentsId = id },
    currentWebContentsId: () => win?.webContents.id ?? null,
    revokeMeetingStartGrants: () => meetingStartActivationAuthority.revokeAll(),
    revokeMeetingMicGrants: (startedAt, reason) => revokeMeetingMicCaptureGrants(startedAt, reason),
    closeLiveSpeakerReceipt,
    cleanupExpiredLiveSpeakerReceipts,
    admitLiveSpeaker: admitLiveSpeakerSession,
    highWater: () => liveSpeakerStartedAtHighWater,
    setHighWater: (startedAt) => { liveSpeakerStartedAtHighWater = startedAt }
  }
}

/** Synchronous meeting identity. Release is confirmed before grants are revoked (A2-5). */
function acceptLiveSpeakerTransition(
  change: ListeningStatePayload,
  authorizeStart: () => boolean = () => true
): boolean {
  return acceptMeetingPhaseTransition(meetingPhaseTransitionDeps(), change, authorizeStart)
}

/** Validate and capture the exact currently-admitted live key before a feed handler's first ASR await. */
function captureLiveSpeakerKey(rawStartedAt: unknown): string | null {
  const parsed = LiveMeetingStartedAtSchema.safeParse(rawStartedAt)
  if (!parsed.success || inputSessionAuthority.meetingStartedAt !== parsed.data) return null
  const receipt = liveSpeakerReceipts.get(parsed.data)
  if (!receipt || !speakerIdProcessingEnabled()) return null
  return receipt.key
}

/** Crash cleanup is discard-only: never snapshot, flush operator audio, or create an enrollment token. */
function discardActiveLiveSpeakerSession(): void {
  const startedAt = inputSessionAuthority.meetingStartedAt
  inputSessionAuthority.releaseMeeting(startedAt, { hardStop: true, reason: 'owner-replaced' })
  if (startedAt === null) return
  const receipt = liveSpeakerReceipts.get(startedAt)
  if (!receipt) return
  liveSpeakerReceipts.delete(startedAt)
  disposeSpeakerKey(receipt.key)
}

function validImportSpeakerAttempt(attempt: ImportSpeakerAttempt): boolean {
  return (
    typeof attempt?.jobId === 'string' &&
    attempt.jobId.length > 0 &&
    Number.isSafeInteger(attempt.attemptId) &&
    attempt.attemptId > 0
  )
}

function beginImportSpeakers(attempt: ImportSpeakerAttempt): boolean {
  if (!validImportSpeakerAttempt(attempt) || importSpeakerOwners.has(attempt.jobId)) return false
  if (!speakerIdProcessingEnabled()) return false
  const key = `import:${attempt.jobId}`
  try {
    if (!getSpeakerId().createSession(key)) return false
    importSpeakerOwners.set(attempt.jobId, { attemptId: attempt.attemptId, key })
    return true
  } catch (error) {
    warnSpeakerFailure('import session admission failed', error)
    return false
  }
}

function captureImportSpeakerKey(attempt: ImportSpeakerAttempt): string | null {
  if (!validImportSpeakerAttempt(attempt)) return null
  const owner = importSpeakerOwners.get(attempt.jobId)
  if (!owner || owner.attemptId !== attempt.attemptId || !speakerIdProcessingEnabled()) return null
  return owner.key
}

function finalizeImportSpeakers(attempt: ImportSpeakerAttempt): Map<string, string> | null {
  const key = captureImportSpeakerKey(attempt)
  if (!key) return null
  try {
    return speakerIdInstance?.finalizeSessionByKey(key) ?? null
  } catch (error) {
    warnSpeakerFailure('import finalization failed', error)
    return null
  }
}

function disposeImportSpeakers(attempt: ImportSpeakerAttempt): void {
  if (!validImportSpeakerAttempt(attempt)) return
  const owner = importSpeakerOwners.get(attempt.jobId)
  if (!owner || owner.attemptId !== attempt.attemptId) return
  importSpeakerOwners.delete(attempt.jobId)
  disposeSpeakerKey(owner.key)
}

/** Apply the Speaker Intelligence privacy policy without constructing the lazy identifier. Turning the
 *  feature off invalidates every token/continuation and drops transient buffers without persisting them.
 *  The active recording identity remains solely so its later keyed Stop can release capture resources. */
function applySpeakerIdPolicy(enabled: boolean): boolean {
  if (!enabled) {
    liveSpeakerReceipts.clear()
    importSpeakerOwners.clear()
    speakerIdInstance?.discardSession()
  } else {
    prepareSpeakerIdentification()
  }
  return enabled
}

function speakerIdProcessingEnabled(): boolean {
  return applySpeakerIdPolicy(getSettings().speakerId.enabled)
}

/** Settings wrappers keep both renderer writes and managed-config reads on the same revocation path. */
function setSettingsWithSpeakerPolicy(patch: Parameters<typeof setSettings>[0]): ReturnType<typeof setSettings> {
  const settings = setSettings(patch)
  applySpeakerIdPolicy(settings.speakerId.enabled)
  return settings
}

function publicSettingsWithSpeakerPolicy(): ReturnType<typeof publicSettings> {
  const settings = publicSettings()
  applySpeakerIdPolicy(settings.speakerId.enabled)
  return settings
}

let speakerPrepare: Promise<void> | null = null
let speakerPrepareRetryAt = 0

/** Fetch and warm the pinned speaker model off the caption path. A missing file must not hold a line. */
function prepareSpeakerIdentification(): Promise<void> {
  if (!getSettings().speakerId.enabled) return Promise.resolve()
  if (speakerEmbeddingIsWarm()) return Promise.resolve()
  if (speakerPrepare) return speakerPrepare
  if (Date.now() < speakerPrepareRetryAt) return Promise.resolve()
  const run = (async () => {
    const path = await ensurePinnedSpeakerModel(speakerModelLocations(), {
      fetchImpl: net.fetch as unknown as SpeakerModelFetch
    })
    if (!path || !getSettings().speakerId.enabled || speakerEmbeddingIsWarm()) return
    await getSpeakerId().available('live')
    if (!speakerEmbeddingIsWarm()) speakerPrepareRetryAt = Date.now() + 30_000
  })()
    .catch((error) => {
      speakerPrepareRetryAt = nextSpeakerPrepareRetry(error)
      warnSpeakerFailure('speaker model prepare failed', error)
    })
    .finally(() => {
      speakerPrepare = null
    })
  speakerPrepare = run
  return run
}

/** Keyed Speaker Intelligence label lookup. A null/unadmitted key returns before settings/profile/native
 *  work, and every failure degrades to no name so transcription remains authoritative. */
async function labelThemAudio(
  samples: Float32Array,
  key: string | null,
  owner: 'live' | 'import'
): Promise<SpeakerLabel | null> {
  if (!key || !speakerIdProcessingEnabled()) return null
  try {
    // The live feed calls this only once the helper is warm. A later upgrade may be the first caller,
    // and that one can wait for the download because the caption is already on screen.
    if (!speakerModelPath()) {
      await prepareSpeakerIdentification()
      if (!speakerModelPath() || !speakerIdProcessingEnabled()) return null
    }
    const label = await getSpeakerId().labelSessionWindow(key, samples, owner)
    return speakerIdProcessingEnabled() ? label : null
  } catch (error) {
    warnSpeakerFailure('labeling failed', error)
    return null
  }
}

/** Keyed operator observation; capture callers pass only an admitted live key. */
async function observeOperatorAudio(samples: Float32Array, key: string | null): Promise<void> {
  if (!key || !speakerIdProcessingEnabled()) return
  try {
    await getSpeakerId().observeSessionOperatorWindow(key, samples, 'live')
    speakerIdProcessingEnabled()
  } catch (error) {
    warnSpeakerFailure('operator observation failed', error)
  }
}

// --- End speaker session ownership ---
import { buildPrewarmMessages } from './llm/prewarm'
import { listModels as listLocalModels, isDownloaded as localModelDownloaded } from './llm/local-models'
import { ensureLocalModel, localModelDownloadState } from './llm/local-model-download'
import { createScreenPreprocess, type ScreenPreprocess } from './screen-preprocess'
import { startForegroundWatcher } from './foreground-watcher'
import { createStopAll } from './infra/process/stop-all'
import { installExitPaths } from './lifecycle/exit-paths'
import { createQuitTrace, observeClosedCleanup, observeQuitWindow } from './lifecycle/quit-trace'
import { createFatalHandler } from './lifecycle/fatal-handler'
import {
  isCurrentCloudSttSender,
  shouldClearCloudSttIpcOwner,
  shouldInvalidateCloudSttOwner,
  type CloudSttWindowOwner
} from './lifecycle/cloud-stt-window-owner'
import { installAppQuitLifecycle } from './lifecycle/app-quit-lifecycle'
import { registerQuitIpc } from './ipc/quit-ipc'
import { registerWindowControlsIpc } from './ipc/window-controls-ipc'
import { QA_IDENTITY_BUILD, installQaFaultHook } from './qa-hooks'
import { createCommandMicAvailability, createVoiceActionsRuntime } from './voice/voice-actions-wiring'
import { createMainVoiceTurns, createOwnerReveal } from './voice/voice-turns-main'
import { registerVoiceActionsIpc } from './ipc/voice-actions-ipc'
import { createSpokenRepliesWiring } from './spoken-replies-wiring'
import { createMainInputSessionWiring } from './lifecycle/input-session-wiring'
import { installQaCaptureSource } from './qa-capture-source'
import { resetDustConversation, prewarmDustConversation, isDustAuthError } from './llm/dust'
import { tellTeamsMeetingChat } from './teams-meeting-notice'
import { getScreenSourcesWithRetry, isUsableScreenSource, screenCaptureUnavailableMessage } from './screen-capture'
import { cropNormalizedRegion } from './features/screen-observation/crop'
import { installScreenObservationSignals } from './features/screen-observation/lifecycle'
import { createScreenMarksRuntime } from './features/screen-marks/runtime'
import { captureReasonForPhase, createScreenObservation } from './features/screen-observation/screen-observation'
import { ScreenScopeSchema, type ScreenRegion, type ScreenScope } from '@shared/screen-observation'
import {
  enqueueIngest,
  exciseDeletedMeeting,
  requestBackfillRun,
  requestSourceRefresh,
  resumeBackfillIfPending,
  reconcileMeetingsInBackground
} from './brain/ingest'
import { runConsolidationIfDue } from './brain/consolidate'
import { isJournalCorruptionBlocked } from './brain/corrections'
import { publishAll, publishMeetingCard, removeWiki } from './brain/publish'
import { closeIntelligenceWindow, isIntelligenceSender, syncIntelContentProtection } from './intelligence'
import { homeHandlesActivate, openHome, syncHomeAfterSettings } from './features/home'
import {
  writeIndex as writeBrainIndex,
  writeGraph as writeBrainGraph,
  readPerson as readBrainPerson,
  writePerson as writeBrainPerson,
  readAccount as readBrainAccount,
  writeAccount as writeBrainAccount,
  writeDeal as writeBrainDeal,
  listEntities as listBrainEntities
} from './brain/store'
import { buildBrainContextWithSources, prewarmBrainMatchKeys } from './brain/context'
import { contextWaitCapMs, createBrainContextDispatch, raceContextWait } from './brain/context-dispatch'
import { createBrainContextOwner } from './brain/context-owner'
import { followUpMemoryContinues, reconcileMemoryAccess } from './memory-partition/memory-access'
import {
  createBrainContextEnvelope,
  unavailableBrainContextEnvelope,
  type BrainContextOwner
} from './brain/context-envelope'
import { buildSystem, buildSystemParts } from './personas'
import { applyCaveman } from '@shared/caveman-ask'
import { isBuiltinConversationMode } from '@shared/mode-skills'
import {
  isOpenAICloudCacheEligible,
  promptCacheKey as makePromptCacheKey,
  resolveOperatorBaseUrl
} from '@shared/operator'
import { cloudflareConnectTarget } from './cloudflare-connect'
import { loadVerifiedSkill, setModeSkillsOverlayRoot, skillLockHashForMode } from './mode-skills'
import {
  operatorAskTransport,
  operatorFundedProviders,
  recordOperatorAsk,
  pathTagForSeatProvider,
  recordOperatorCrmSend,
  recordOperatorRating,
  startOperatorRuntime
} from './operator-ingest'
import { classifyQuestionType } from '@shared/question-type'
import { BoundedSet } from './bounded-set'
import { installEgressGuard } from './net/egress-guard'
import { buildCrmIngestEvent, meetingFileHash, operatorRetryEvent, shouldIngestCrm } from './operator-crm'
import { startOperatorOverlayPoll } from './operator-overlay'
import { activateOperatorLicenseFromIpc } from './operator-license-service'
import { enrollmentAfterHeartbeat, enrollmentTick } from './operator-enrollment'
import { enrollmentOnSignedIn, operatorReportingSnapshot, startOperatorEnrollment } from './operator-enrollment-runtime'
import { operatorManaged } from './operator-seat'
import { OPERATOR_REPORTING_SETTINGS_DEFAULTS } from '@shared/operator-reporting-settings'
import { operatorGate, operatorPlanSnapshot } from './operator-entitlements-state'
import { operatorIntegrationsSnapshot, registeredOperatorMcpServers } from './operator-integrations'
import { initLogging, mainLog, auditLog, auditLogPath } from './logger'
import { CommandConfirmation } from './command-confirmation'
import { createCommandConfirmRuntime } from './voice/command-confirm-runtime'
import { registerCommandConfirmIpc } from './ipc/command-confirm-ipc'
import { shortcutClaimKey } from './shortcut-claim-key'
import { ensureMetisCommandRuntime, getMetisCommandRuntime } from './metis-command-register'
import { smokeReopenAction } from './smoke-reopen-action'
import { installHandoff } from './features/handoff/handoff-wiring'
import {
  consumeSecurityLimit,
  RATE_LIMIT_USER_MESSAGE,
  shouldSampleIpcDeny,
  takeHotPath,
  type SecurityLimitBucket
} from './security-limits'
import { safeMeetingBasename } from './meeting-path'
import { isHighTierAsrModelReady, removeHighTierAsrModel } from './asr-model-download'
import { asrImportModelState } from './asr-import-model-state'
import { asrModelBytes } from './asr-model-manifest'
import { hasHighMemoryWhisperImportHeadroom } from '@shared/asr-hardware-preference'
import { beginBootWatch, endBootWatch, describeEarlyDeath } from './boot-sentinel'
import {
  buildTrayInStages,
  createSingleFlight,
  formatTrayAccelerator,
  trayListenBase,
  traySettingsAccelerator,
  traySettingsLabel,
  loadPresizedTrayIcon,
  scheduleTrayAfterFirstPaint,
  trayIconPaths,
  yieldToEventLoop
} from './boot-tray'
import {
  BOOT_WINDOW_OPTIONS,
  BOOT_WINDOW_VARIANT,
  takeBootWindowPrewarmMs,
  yieldBeforeBootWindow
} from './boot-window-rendering'
import {
  isBootFirstShowDeferred,
  navigateWindow,
  scheduleCurrentFirstShow,
  withBootFirstShowDeferred
} from './lifecycle/first-show'
import { createBootWork, type BootWork } from './lifecycle/boot-work'
import { captureDraftSettingsBoundary, getPublishedSettingsObservation } from './settings-observation'
import { registerDraftTranscriptIpc } from './ipc/draft-transcript-ipc'
import { registerRecoveredDraftCountIpc } from './ipc/recovered-draft-count-ipc'
import { registerDiscardSavedTranscriptIpc } from './ipc/discard-saved-transcript-ipc'
import { registerMeetingMicIpc } from './ipc/meeting-mic-ipc'
import { registerBrainIpc } from './ipc/brain-ipc'
import { OPERATOR_STATUS_SIGNED_OUT, registerOperatorReportingIpc } from './ipc/operator-reporting-ipc'
import { registerRecallIpc } from './ipc/recall-ipc'
import { createExportService } from './features/export/export-service'
import { registerExportIpc } from './ipc/export-ipc'
import { registerHistoryIpc } from './ipc/history-ipc'
import { openUserPath } from './ipc/open-linux-path'
import { registerWorkspaceIpc } from './ipc/workspace-ipc'
import { registerImportAudioIpc } from './ipc/import-audio-ipc'
import { RecoveredDraftCount } from './recovered-draft-count'
import { registerInputCaptureIpc } from './ipc/input-capture-ipc'
import {
  activationFrameFromEvent,
  commandLeaseGuard,
  commandSpeechOwnerResolver,
  createConversationWiring,
  mainActivationFrame
} from './lifecycle/conversation-wiring'
import {
  bindRendererResets,
  createOwnerSessionWiring,
  currentMeetingContexts,
  ownerSessionLifecycle
} from './lifecycle/owner-session-wiring'
import { applyAskContext, createAskContextGate, prewarmText } from './features/session-context/ask-context'
import { askStartFailureMessage, createAskTurns } from './features/session-context/ask-turn'
import { applyAmbientScreenContext, composeContextGrants, createManifestCollector } from './features/context-grants'
import type { ContextGrants } from './features/context-grants'
import { recoverOrphanDrafts } from './features/meetings/draft-recovery'
import { writeMeetingOnce } from './features/meetings/save-identity'
import { bindOverlayShownState } from './lifecycle/overlay-visibility'
import { startRunObservability, timeBootStage, type RunObservability } from './infra/observability/run-observability'
import { noteUserInput, runAsMaintenance, settlePriorExit, startMaintenanceGate } from './infra/scheduler/maintenance'
import { createResponsivenessTracker } from './infra/observability/responsiveness-tracker'
import { crashDetail, type CrashKind } from './infra/observability/crash-taxonomy'
import { createRevealTrace } from './infra/observability/reveal-trace'
import { createHistoryTracer } from './infra/observability/history-trace'
import { copyDiagnosticsSummary } from './infra/observability/diagnostics-summary'
import { createReloadBudget } from './lifecycle/reload-budget'
import { formatRenderLoopDiagnostics, showRenderLoopHaltedDialog } from './lifecycle/render-loop-halted-dialog'
import { installProxyAwareFetch } from './net/install-proxy'
import {
  authStatus,
  signIn as authSignIn,
  signOut as authSignOut,
  requireAuth,
  captureAuthSessionBoundary,
  authSessionGeneration,
  setSessionClearedHandler,
  resetSpeechAuthProfile,
  completeSpeechAuthProfileReset,
  ssoBootstrapAllowed
} from './auth'
import { handoffAfterSignIn } from './auth-sign-in-handoff'
import { calendarToday } from './calendar'
import { createMeetingAlert } from './calendar/meeting-alert'
import { createMeetingAutoStartHost } from './calendar/meeting-autostart-host'
import { createRendererCrashThrottle, pruneCrashLogs } from './crash-log-prune'
import * as importJobsSnapshotIpc from './import-jobs-snapshot-ipc'
import { fetchTeamsTranscriptForMeeting } from './graph-transcript'
import { retryWhileTranscriptPending } from './infra/scheduler/teams-transcript-retry'
import {
  parakeetModelReady,
  ensureParakeetModel,
  parakeetTranscribe,
  parakeetTranscribeDictation,
  parakeetRelease,
  peekParakeetHostFault,
  killParakeetHostForQuit
} from './parakeet'
import { noteListening } from './listening-state-ipc'
import { appleSpeechLocale, appleSpeechTranscribe, sweepAppleSpeechTemp } from './apple-speech'
import {
  startCloudSttLive,
  stopCloudSttLive,
  pushCloudSttPcm,
  updateCloudSttLiveLanguage
} from './cloud-stt/live-session'
import { cloudSttRequestBelongsToOwner, replaceCloudSttSessionIfCurrent } from './cloud-stt/session-replacement'
import { legacyDirectTokenGated, readLegacyCloudflareToken, resolveCloudSttGatewayId } from './cloud-stt/credentials'
import { resolveEnterpriseLiveProfile } from '../shared/enterprise-live-profile'
import { cloudSttStartAcknowledgement, resolveCloudSttStartProvider } from '../shared/cloud-stt-start'
import { shouldRecoverCompletedOnboardingExit } from './onboarding-exit-fallback'

import {
  resetLanguageFollow as resetImportLanguageFollow,
  setWhisperImportTierAdmission,
  whisperImportTranscribe,
  stopWhisperHost
} from './whisper-import'
import { buildPolishPrompt, parsePolishResponse, polishBatches, type PolishLine } from './polish'
import { detectLanguage as detectTextLanguage } from '@shared/lang-id'
import { assertBrokerSpeechSettingsPatch } from '@shared/broker-speech-settings'
import { SpeechCaptureGrantRegistry } from './capture-permissions/speech-capture-grant'
import { registerListenDisplayMedia } from './capture-permissions/listen-display-media'
import { startSpeechDesktopBootstrap } from './speech-desktop-bootstrap'
import { speechDesktopBoundaryOptions } from './speech-desktop-boundary'
import {
  ImportJobManager,
  MAX_CONCURRENT_DECODES,
  armDecoderReadyWait,
  catchFailDecoder,
  decoderSlotIsStale,
  decodeSkipThrough,
  scheduleImportRecovery,
  type DecoderReadyWait,
  type ImportJob,
  type ImportSpeakerAttempt
} from './import-jobs'
import { isMainWindowDenial, mainWindowSenderDenial } from './ipc/sender-auth'
import {
  runImportedRecap as runImportedRecapJob,
  importedTranscriptText as formatImportedTranscriptText
} from './import-recap'
import {
  scheduleIntelligenceIndex,
  catchUpIntelligenceIndexIfNeeded,
  runIntelligenceIndex,
  setIntelligenceIndexWork
} from './brain/intelligence-index'
import { startIntelligenceWork } from './brain/intelligence-work'
import {
  prepareSpeechPackRuntime,
  registerOptionalModelProvisioningIpc,
  startSpeechPackDesktopFromMain
} from './speech-pack-bootstrap'
import { getPackageRuntimeContract } from './features/components/speech-pack/package-runtime-state'
import { registerAsrAssetsIpc } from './ipc/asr-assets-ipc'
import { registerParakeetAssetsIpc } from './ipc/parakeet-assets-ipc'
import {
  ensureImportAsrAssets,
  asrAssetsProgress,
  asrAssetsStatusSnapshot,
  importAsrAssetsReady,
  userDataAsrRoot,
  userDataSpeechPackRoot,
  asrModelProtocolSpeechPackOptions
} from './asr-bundled-ensure'
import { saveNoteWithEffects } from './note-save'
import { EncryptedImportJobStore } from './import-job-store'
import { createImportMeetingWriteAdapters } from './import-meeting-write-adapters'
import { overlayAppWindow } from './windows/overlay-app-window'
import { createMoveSizeLatch, overlayMouseIgnore, resetOverlayAir } from './windows/overlay-pointer'
import { allowsSpeculativeLocalWork } from './import-memory-pressure'
import { bundledFfmpegPath, startFfmpegDecode, type FfmpegDecoder } from './ffmpeg-decoder'
import { sameFileDocument } from './file-url'
import {
  saveMeeting,
  meetingDurationMin,
  saveDraftTranscript,
  preserveDraftTranscript,
  discardDraftTranscript,
  clearDraftTranscript,
  recapMarkdownToHtml,
  resolveMeetingsFolder,
  ensureMeetingsFolder,
  sweepStaleTempFiles
} from './transcripts'
import {
  getPlatformPermissions,
  permissionAskTargets,
  probeScreenCapture,
  noteScreenCaptureOutcome,
  windowsScreenStatus
} from './platform-perms'
import { collectVisionStream, runScreenCaptureCheck } from './screen-capture-check'
import { VISION_CHECK_PROMPT, VISION_CHECK_SYSTEM } from '@shared/screen-capture-check'
import { visionCheckContextFromSettings } from './screen-check-context'
import {
  listMeetingsNeedingRecap,
  recallRead,
  deleteMeetingAndRetract as deleteMeeting,
  deleteMeetingAtPath,
  updateMeetingRecap,
  updateMeetingTranscript,
  isMeetingConfidentialOnDisk,
  sweepExpiredMeetings
} from './recall'
import * as updater from './updater'
import { registerUpdateIpc } from './ipc/update-ipc'
import { registerOverlayAirIpc } from './ipc/overlay-air-ipc'
import { createReconcileDeps, createUpdaterDeps } from './update/update-composition'
import { runSelfTest, redirectSelfTestUserData } from './selftest'
import { devEnv, devToolsEnabled } from './dev-env'
import { importDustCliSession, refreshDustCliSession } from './dustcli'
import { ensureManagedDustCli } from './dust-cli-chat'
import { credentialLifecycle, disconnectProvider } from './lifecycle/credential-lifecycle-wiring'
import { applySettingsSetGuards } from './settings/settings-set-guards'
import { redactCredentialSettings } from '@shared/credential-inventory'
import { abortAllAskStreams, askTiming, boundedAnswerAskId } from './ask-stream-registry'
import { answerInstantly } from './instant-answer-ask'
import {
  beginDustDeviceLogin,
  pollDustDeviceLoginOnce,
  listDustWorkspacesForToken,
  completeDustOAuthLogin,
  cancelDustDeviceLogin,
  refreshDustOAuthSession,
  retireDustOAuthSession
} from './dust-oauth'
import { asrManifestComplete } from './asr-manifest'
import { createAsrModelProtocolHandler } from './asr-model-protocol'
import { detectCli, setupCli, installCli, loginCli, prewarmCli, checkCliSession, connectCliSession } from './cli'
import { autoSelectCliSessions } from './cli-autoselect-wiring'
import { connectMcp } from './mcp/mcpClient'
import { mcpCallRuntime, mcpTargetFor, type McpCallResult } from './features/connectors/mcp-call-runtime'
import { createMcpPushTransport } from './features/connectors/mcp-refresh-transport'
import { resolveWriteTargets } from './mcp/write-tools'
import {
  discoverClickupList,
  loudClickupError,
  parseTaskUrl,
  prepareClickupPush,
  savedClickupList,
  upsertClickupDestination,
  type ClickupList
} from './mcp/clickupPush'
import { appendTimeSavedEvent, summarizeTimeSaved } from './time-saved-log'
import {
  estimateEmailSummaryMinutes,
  estimateMcpPushMinutes,
  estimateNoteTakingMinutes,
  estimateSecondBrainMinutes,
  wordsFromTexts
} from '@shared/time-saved-events'
import { outlookWriteStatus, runConnectorWrite } from './features/connectors/connector-runtime'
import { outboundActionId, pushQueue, type OutboundAction, type OutboundActionKind } from './mcp/pushQueue'
import {
  activateLicenseForRenderer,
  activateMemberLicense,
  checkLicenseGrace,
  deactivateMemberLicense,
  fetchLicenseConfig,
  heartbeat,
  identitySnapshot,
  importLicenseMetis,
  licenseDisplayStatus,
  memberLicenseStatus,
  noteQualifyingUse,
  verifyCachedMemberLicense
} from './license'
import {
  setMcpApiKey,
  getMcpApiKey,
  clearMcpApiKey,
  hasMcpApiKey,
  setMcpRefreshToken,
  clearMcpRefreshToken
} from './mcp/mcpSecrets'
import { runClickupOAuth, CLICKUP_MCP_ENDPOINT } from './mcp/clickupOAuth'
import {
  runPlaneOAuth,
  savePlaneClientAndTokens,
  PLANE_MCP_OAUTH_ENDPOINT,
  PLANE_MCP_PAT_ENDPOINT
} from './mcp/planeOAuth'
import { scheduleRebuild, purgeGraphArtifacts, acquireGraphBuildFence } from './graphify'
import { SaveMeetingSchema, SaveNoteSchema, stripProvisionalLines, type TranscriptLine } from '@shared/ipc'
import {
  PROVIDERS,
  PROVIDER_IDS,
  providerBaseUrl,
  requiresUserBaseUrl,
  resolveModelTier,
  applyInteractiveGuardrail,
  holdTierClass,
  pinsDustBaseAgent,
  reasoningEffortFor,
  type ProviderId,
  type ProviderDef
} from '@shared/providers'
import { askMetrics, planAsk } from './ask-route'
import { HedgeRace, HEDGE_DELAY_MS, HEDGE_DELAY_SUGGEST_MS, canHedgePrimary, type HedgeLeg } from './llm/hedge'
import { ThinkStripper } from './llm/think-strip'
import { redactSecrets } from '@shared/redact'
import { isSafeAccelerator } from '@shared/accelerator'
import { formatResetPhrase } from '@shared/reset-time'
import { applySpeakerNames, clusterNamePairsFromAlignment } from '@shared/transcript-align'
import { freezeAsciiUserAgent } from './app-user-agent'
import {
  importEmbeddedCloudflareKey,
  embeddedCloudflareKeyAvailable,
  restoreEmbeddedCloudflareKey
} from './embedded-cloudflare-key'

/**
 * Builds the `refreshDustAuth` callback a Dust-routed stream/recap call hands to createStream — branches
 * on which login path minted the CURRENT session (dustSessionOrigin) so a mid-stream 401 always re-mints
 * through the SAME flow the token came from. Mixing the native-OAuth and CLI-import refresh paths for one
 * session would recreate the single-use-rotating-refresh-token race each refresh function individually
 * guards against (see dust-oauth.ts's and dustcli.ts's own single-flight comments).
 */
function makeRefreshDustAuth(current: {
  dustSessionOrigin: 'oauth' | 'cli'
  dustWorkspaceId: string
  dustBaseUrl: string
}): () => Promise<{ apiKey: string; workspaceId: string; baseURL: string } | null> {
  return async () => {
    if (current.dustSessionOrigin === 'oauth') {
      const fresh = await refreshDustOAuthSession()
      if (!fresh.ok || !fresh.token) return null
      return { apiKey: fresh.token, workspaceId: current.dustWorkspaceId, baseURL: current.dustBaseUrl }
    }
    const fresh = await refreshDustCliSession()
    if (!fresh.ok || !fresh.token || !fresh.workspaceId) return null
    setApiKey('dust', fresh.token)
    const baseURL = fresh.baseUrl || 'https://dust.tt'
    setSettings({ dustWorkspaceId: fresh.workspaceId, dustBaseUrl: baseURL, dustTokenMintedAt: Date.now() })
    auditLog('dust.token.refreshed', { at: 'cli-mid-stream' })
    return { apiKey: fresh.token, workspaceId: fresh.workspaceId, baseURL }
  }
}

// KEYSTORE BACKEND — the default is PLATFORM-SPECIFIC, not global.
//
// macOS production does not force the file keystore. Packaged darwin sets ASKTOTO_MAC_KEYCHAIN_KEY so
// the master key stays in the login Keychain via /usr/bin/security, and Dust import plus safeStorage
// recovery stay available. Only an isolated profile (ASKTOTO_USERDATA: the Mac test, or self-test)
// defaults ASKTOTO_LOCAL_KEYSTORE, and only the exact string 1 enables it. "true" does not.
// USERDATA is the gate rather than ASKTOTO_MAC_KEYCHAIN_KEY: production sets that keychain flag on
// every darwin launch, so keying the default off it would turn the file keystore on for every Mac user.
//
// Windows (NOT forced): none of the above applies. safeStorage there is DPAPI-backed, tied to the
// signed-in Windows account rather than to the binary's code signature, and never shows a prompt.
// Forcing the file keystore anyway made useFileBackend() permanently true, which made canWrap
// permanently false (secrets.ts) — so the AES-256 master key was written to secret-key.bin as 32 RAW
// bytes sitting next to the ciphertext it protects. Leaving the var unset lets DPAPI wrap that key
// (and lets settings/API keys/transcript content keys use safeStorage directly), so a bare copy of
// the userData folder is no longer decryptable. TRADEOFF: the profile becomes bound to this Windows
// user account — see the DPAPI note in secrets.ts and the recoverEncryptedProfile IPC.
//
// `??=` runs only when ASKTOTO_USERDATA is set, so an explicit override already in the environment
// stays untouched — including forcing the file keystore on Windows for isolated QA.
// ENT-029: Métis branding without non-ASCII Chromium headers; run before any display-name change or session.
freezeAsciiUserAgent(app)
if (process.platform === 'darwin' && !localKeystoreEnabled()) process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'

// Self-test must own a throwaway userData before anything resolves userData; no-op unless
// devEnv(ASKTOTO_SELFTEST). Setting ASKTOTO_USERDATA lets the ASKTOTO_USERDATA handling immediately
// below, and resolveMeetingsFolder()'s own ASKTOTO_USERDATA check (transcripts.ts), apply the throwaway
// directory through the one QA-isolation mechanism instead of a second, self-test-only one (M2-0004).
redirectSelfTestUserData()

// Final user-data profile, set before crashReporter resolves a default; long Windows paths get the \\?\ prefix.
// biome-ignore format: index.ts is at its line ceiling; this stays one line.
if (process.env.ASKTOTO_USERDATA) { process.env.ASKTOTO_LOCAL_KEYSTORE ??= '1'; app.setPath('userData', chromiumProfilePath(process.env.ASKTOTO_USERDATA)) }

// Unpackaged (npm run dev / QA) runs must never share the packaged app's userData: its settings.json
// is safeStorage-encrypted under the packaged binary's keychain identity, so a dev process can't
// decrypt it — reads fall back to defaults (onboarding reappears) and the write guard refuses to
// clobber it, wedging onboarding at the last slide. A '-dev' suffixed profile sidesteps all of it.
if (!app.isPackaged && !process.env.ASKTOTO_USERDATA) {
  app.setPath('userData', `${app.getPath('userData')}-dev`)
}

// Unpackaged Electron.app still ships CFBundleName "Electron". setName changes
// app.getName() / About / some menus to Métis. The macOS menu-bar process name
// stays Electron unless a wrapper .app overrides Info.plist — do not invent
// a second product name for unpackaged builds. Packaged Metis.app already
// uses CFBundleDisplayName Métis.
if (!app.isPackaged) {
  try {
    app.setName('Métis')
  } catch {
    /* headless */
  }
}

// Profile-dir migration across product-name changes. userData follows CFBundleName, so each rename
// moved the packaged dir: "AskToto" → "Métis" (rebrand) → "Metis" (ASCII bundle name — the accented
// "Métis Helper" child-process bundles crashed Chromium at launch on macOS 26+/Tahoe; see the
// productName note in electron-builder.yml). Adopt the newest existing prior profile once so settings,
// transcripts, and secret-key.bin survive the rename. Must run before anything opens userData.
if (app.isPackaged && !process.env.ASKTOTO_USERDATA) {
  try {
    const ud = app.getPath('userData')
    if (!existsSync(join(ud, 'settings.json'))) {
      // Newest-first: adopt the most recent prior name that actually holds a profile.
      const legacy = ['Métis', 'AskToto']
        .map((n) => join(dirname(ud), n))
        .find((p) => existsSync(join(p, 'settings.json')))
      if (legacy) {
        // Electron may have pre-created the new dir empty; clear it so rename can land.
        if (existsSync(ud)) rmdirSync(ud)
        renameSync(legacy, ud)
      }
    }
  } catch {
    // Non-fatal: worst case is a fresh profile; never block launch on a migration.
  }
}

// LOCAL-ONLY native crash capture (zero telemetry — uploadToServer:false means minidumps land in
// app.getPath('crashDumps') under userData and are NEVER transmitted anywhere; consistent with the
// no-crashReporter-upload design note near the uncaught-exception dialog below). Without this, a native
// Chromium CHECK crash (observed once: Electron 39.8.10 startup thread-pool SIGTRAP on the macOS 27
// beta, no app frames in the stack) dies invisibly — the OS crash log is the only trace and nothing in
// the app's own diagnostics can even count it. Must run before app ready.
crashReporter.start({ uploadToServer: false })

// Belt-and-braces with the per-meeting powerSaveBlocker below: keep Chromium itself from ever
// deprioritizing the (hidden) renderer that hosts the transcription worker. Must run before app ready.
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// QA-identity builds only (compiled out of shipping bytes): a profile WAV may feed Chromium's fake mic. Before ready.
if (QA_IDENTITY_BUILD) installQaCaptureSource(app, auditLog)

const BAR_WIDTH = 880
const BAR_HEIGHT = 84 // initial idle height of the slimmer two-row widget; useAutoResize grows it for answers
const BAR_MIN_HEIGHT = 44 // floor for the resize clamp so the collapsed control mini-pill can shrink fully
// Ceiling used when telling the Intelligence dashboard what to open clear of. NOT BAR_HEIGHT: that is the
// initial idle constant (84), while a real collapsed bar measures ~120 once its two rows render, so
// capping at 84 described a shorter bar than exists and the collision check missed a 23px overlap that
// was really there. This is the height a COLLAPSED bar can occupy, with margin — high enough to cover the
// real thing, low enough that an expanded panel (up to ~992) cannot shove the dashboard off-screen.
const BAR_COLLAPSED_MAX_HEIGHT = 160
const PILL_WIDTH = 220 // narrow width for the collapsed control mini-pill (so it isn't a wide click-trap)

/** Content protection hides the window from screen capture. Disable via env for dev-only inspection ONLY —
 *  devEnv() gates it to unpackaged builds so a packaged process can never have capture protection
 *  stripped by `setx ASKTOTO_DISABLE_CP 1` + relaunch (see dev-env.ts).
 * Onboarding is part of the user-visible app and receives the same protection decision. The setting
 * defaults off, so setup stays in a screen share until the user turns the eye on. Release
 * diagnostics prove readiness from bounded metadata rather than by forcing setup capturable. */
function contentProtectionOn(): boolean {
  if (devEnv('ASKTOTO_DISABLE_CP')) return false
  return getSettings().contentProtection
}

// Private View — the user's "don't look at my screen" switch (Settings → Privacy).
// Distinct from contentProtection above, which only hides the WINDOW from other apps' capture.
// The two promises used to share one flag. While that flag defaulted ON it also killed screen-asks
// on every fresh install, which is why they were split. contentProtection now defaults OFF.
// Private View is the STRONGER of the two promises — it stops us capturing at all — so the same
// dev-only env gate applies (MQA-148): this is the single authority behind getScreenshot()'s pre- and
// post-capture checks and screen-preprocess's describe pass, so an ungated `setx ASKTOTO_DISABLE_CP 1`
// would open every one of them at once while Settings still read "on".
function privateViewOn(): boolean {
  if (devEnv('ASKTOTO_DISABLE_CP')) return false
  return getSettings().privateView
}

let win: BrowserWindow | null = null
let tray: Tray | null = null
let audioSelfTest = false // the arm is a setup self-test (a tone, nothing recorded), not a meeting
const speechCaptureGrants = new SpeechCaptureGrantRegistry()
let speechNavigationEpoch = 1
const commandConfirm = createCommandConfirmRuntime({
  isAuthenticated: requireAuth,
  isRecordingMeeting: () => inputSessionAuthority.hasMeetingReservation,
  showForConfirm: () => (win && !win.isDestroyed() ? showForConfirm(win) : undefined),
  blurWindow: () => win?.blur()
})
const commandControl = new CommandConfirmation({
  ...commandConfirm.deps,
  isAuthenticated: requireAuth,
  hasListenEntitlement: () => operatorGate('listen').allowed,
  getOwner: () => win,
  isOnboardingExclusive: () => onboardingExclusiveLive() || islandResting(),
  audit: (event, metadata) => auditLog(event as Parameters<typeof auditLog>[0], metadata)
})

// Electron can dispatch an invoke that the retiring overlay queued just before a constructor-required
// window swap. This is deliberately an exact, short-lived identity record — not a second trusted-window
// class. It is consumed only by three teardown-safe handlers below (no-op / capability defaults), while
// every privileged mutation continues through assertMainWindow against the live window.
const RETIRING_OVERLAY_IPC_GRACE_MS = 5_000
type RetiringOverlaySender = { contents: Electron.WebContents; url: string; expiresAt: number }
const retiringOverlaySenders = new Map<number, RetiringOverlaySender>()

function rememberRetiringOverlaySender(overlay: BrowserWindow): void {
  const now = Date.now()
  for (const [id, sender] of retiringOverlaySenders) {
    if (sender.expiresAt <= now) retiringOverlaySenders.delete(id)
  }
  try {
    const contents = overlay.webContents
    retiringOverlaySenders.set(contents.id, {
      contents,
      url: contents.getURL(),
      expiresAt: now + RETIRING_OVERLAY_IPC_GRACE_MS
    })
  } catch {
    // A browser window can be destroyed between the caller's guard and this registration. That window
    // cannot be a valid grace sender, so the normal fail-closed IPC boundary remains in force.
  }
}

function isRecentlyRetiredOverlaySender(event: Electron.IpcMainInvokeEvent): boolean {
  let id: number
  try {
    id = event.sender.id
  } catch {
    return false
  }
  const sender = retiringOverlaySenders.get(id)
  if (!sender) return false
  if (sender.expiresAt <= Date.now()) {
    retiringOverlaySenders.delete(id)
    return false
  }
  // A numeric WebContents ID is normally unique for the process, but keeping the object identity closes
  // even a theoretical ID-reuse gap: a different renderer can never inherit a retiring overlay's grace.
  if (event.sender !== sender.contents) {
    retiringOverlaySenders.delete(id)
    return false
  }
  const frame = event.senderFrame
  // Match the same top-frame + exact URL constraint as assertMainWindow. A stale subframe or any other
  // WebContents cannot borrow this grace record.
  return !!frame && frame.parent === null && frame.url === sender.url
}

type CloudSttIpcOwner = { webContentsId: number; generation: number; captureId?: string }
let cloudSttIpcGeneration = 0
let cloudSttIpcOwner: CloudSttIpcOwner | null = null

function setCloudSttIpcOwner(owner: CloudSttIpcOwner | null): void {
  if (cloudSttIpcOwner === owner) return
  cloudSttIpcOwner = owner
  speechPackCaptureRevision += 1
  speechPackDesktop?.refresh()
  rebuildTrayMenu()
}

/** Only the renderer that opened the current live-STT session may receive its tail callbacks. */
function isCurrentCloudSttOwner(owner: CloudSttIpcOwner, sender: { id: number; isDestroyed: () => boolean }): boolean {
  return cloudSttIpcOwner === owner && isCurrentCloudSttSender(win, owner.webContentsId, sender)
}

/** Renderer replacement/close is a hard boundary: never leave cloud sockets or old callbacks alive. */
function invalidateCloudSttOwner(owner?: CloudSttWindowOwner<BrowserWindow, Electron.WebContents>): void {
  const context = speechCaptureGrants.getAcceptedListenContext()
  if (shouldInvalidateCloudSttOwner(win, context?.webContents as Electron.WebContents | undefined, owner)) {
    speechNavigationEpoch += 1
    speechPackCaptureRevision += 1
    speechCaptureGrants.invalidateAll()
    speechDesktop?.invalidate('renderer-navigation')
  }
  if (!shouldClearCloudSttIpcOwner(cloudSttIpcOwner?.webContentsId, owner)) return
  cloudSttIpcGeneration += 1
  setCloudSttIpcOwner(null)
  void stopCloudSttLive()
}
const meetingAutoStart = createMeetingAutoStartHost({
  isRecording: () => isMeetingListening(),
  isSpeechLeaseActive: () => inputSessionAuthority.activeLease !== null,
  toggleListen: () => sendHotkey('toggle-listen'),
  reveal: () => reveal('notification-click', { focus: false })
})
let speechPackDesktop: ReturnType<typeof startSpeechPackDesktopFromMain> | null = null
let speechDesktop: ReturnType<typeof startSpeechDesktopBootstrap> | null = null

function isMeetingListening(): boolean {
  return inputSessionAuthority.hasMeetingReservation
}

function setListeningActive(on: boolean): void {
  meetingAutoStart.noteListening(on)
  const listeningActive = isMeetingListening()
  if (listeningActive === on) return
  if (!on) screenObservation.revoke('session-ended') // a stopped session cannot publish a late screen answer
  speechPackCaptureRevision += 1
  speechPackDesktop?.refresh()
  rebuildTrayMenu()
}

function bindMeetingPhaseSideEffects(): void {
  bindMeetingPhaseRuntime({
    grants: speechCaptureGrants,
    markCapturing: (startedAt) => inputSessionAuthority.markMeetingCapturing(startedAt),
    bindObserver: (observer) => inputSessionAuthority.bindMeetingPhaseObserver(observer),
    getWindow: () => win,
    getSpeechDesktop: () => speechDesktop,
    navigationEpoch: () => speechNavigationEpoch,
    noteRecordingOff: () => noteListening(false),
    revokeScreen: () => screenObservation.revoke('session-ended'),
    bumpSpeechPack: () => { speechPackCaptureRevision += 1 },
    refreshSpeechPack: () => speechPackDesktop?.refresh(),
    setTrayRecording,
    setRecordingPowerSaveBlock,
    rebuildTrayMenu,
    phaseChannel: IPC.meetingPhaseChanged
  })
}

function setAudioArmed(on: boolean): void {
  const audioArmed = speechCaptureGrants.isArmed()
  speechCaptureGrants.setArmed(on)
  if (audioArmed === on) return
  // A setup self-test is not a meeting: it must not pause a download or change the capture identity.
  if (!audioSelfTest) { speechPackCaptureRevision += 1; speechPackDesktop?.refresh() }
  rebuildTrayMenu()
}

function presenterState(): PresenterState {
  if (!win || win.isDestroyed() || !win.isVisible()) return { kind: 'HIDDEN' }
  if (islandResting()) return { kind: 'PARKED', layout: liveOverlayLayout() }
  return { kind: 'REVEALED' }
}
const captureActiveForDownloads = (): boolean => // real capture pauses optional downloads; a setup self-test does not
  captureActiveForDownloadsState({
    meetingPhase: inputSessionAuthority.meetingPhase,
    loopbackArmed: speechCaptureGrants.isArmed(),
    audioSelfTest,
    cloudSttActive: cloudSttIpcOwner !== null
  })

function captureActiveForWindowRestart(): boolean {
  return captureActiveForWindowRestartState({
    meetingPhase: inputSessionAuthority.meetingPhase,
    loopbackArmed: speechCaptureGrants.isArmed(),
    cloudSttActive: cloudSttIpcOwner !== null
  })
}
let lastPlainAskAt = 0 // 0 = no live follow-up window; the next plain ask always starts clean
let lastBarHeight = BAR_HEIGHT // remember the bar's content height to restore on settings exit
// The top edge the USER last put the window at (drag, hotkey move, display reanchor). resizeTo slides the
// window up when a growing panel would run off the bottom, but that slide used to be permanent: it wrote
// the raised y back as the new position, and shrinking never undid it. One long answer therefore walked a
// bar parked near the bottom all the way to the top of the screen, 24px at a time, and it stayed there.
// Keeping the anchor separate lets the slide be temporary — up to fit, back down when the content shrinks.
const userAnchor = createUserAnchor(() => win, screen)
let currentWidth = BAR_WIDTH // window width; narrows to PILL_WIDTH while collapsed to the control mini-pill
// Session chrome lives in overlay-state.ts. These read it; applyOverlayChrome is the only writer.
// Mini-pill. Its short height must not replace lastBarHeight, or expanding flashes that tiny height.
function isMinimized(): boolean { return readOverlayChrome().minimized }
function islandResting(): boolean { return readOverlayChrome().islandResting }
function overlayPinned(): boolean { return readOverlayChrome().pinned }
function settingsSurfaceOpen(): boolean { return readOverlayChrome().settingsSurfaceOpen }
function overlayParkLatched(): boolean { return readOverlayChrome().parkLatched }
let overlayCursorWatchTimer: ReturnType<typeof setTimeout> | null = null
let overlayCursorWatchLastPoint: { x: number; y: number } | null = null
let overlayCursorWatchLastGeometryAt = 0
let overlayCursorWatchEnteredAt: number | null = null
let overlayCursorWatchHovering = false
let overlayCursorWatchHeldCursor: { x: number; y: number } | null = null // latched pointer on the last tick that kept the bar open
let rightEdgeUnhoveredRevealAt: number | null = null // right-edge reveal the pointer has not visited yet
// Electron can accept an onboarding setBounds request and then let the compositor clamp it into a
// normal-window card. Keep this narrowly scoped to the opaque onboarding owner; normal overlay layouts
// must remain free to resize and park themselves.
let exclusiveBoundsWatchTimer: ReturnType<typeof setInterval> | null = null
let exclusiveBoundsEventGuard: { window: BrowserWindow; displayId: number; stop: () => void } | null = null
const EXCLUSIVE_BOUNDS_WATCH_INTERVAL_MS = 250
const EXCLUSIVE_BOUNDS_WATCH_DURATION_MS = 2_000
const EXCLUSIVE_BOUNDS_MAX_RECONCILIATIONS = 4
let overlayLeaveParkTimer: ReturnType<typeof setTimeout> | null = null
const streams = new Map<string, { abort: () => void }>()
let importJobs: ImportJobManager | null = null
let highMemoryWhisperImportReserved = false
let decoderWin: BrowserWindow | null = null
let decoderJobId: string | null = null
let decoderExpectedUrl = ''
let closingDecoderJobId: string | null = null
let sourceAck: { jobId: string; resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout } | null =
  null
const decoderReadySlot: { current: DecoderReadyWait | null } = { current: null }
const ffmpegDecoders = new Map<string, FfmpegDecoder>()

/** Imports retain memory ahead of all unattended local starts; active user requests stay untouched. */
function speculativeLocalWorkAllowed(): boolean {
  return allowsSpeculativeLocalWork(importJobs?.hasMemoryHeavyWork() === true, highMemoryWhisperImportReserved)
}
// "Notified once" keys. Bounded: a session that runs for days imports many files, and an unbounded Set
// here was one of the two module-level structures that only ever grew (RAM audit, 2026-09-05).
const notifiedImportJobs = new BoundedSet<string>(500)
const transcriptSaveReceipts = createMainTranscriptSaveReceipts()
const recoveredDraftCount = new RecoveredDraftCount()
function publishRecoveredDraftCount(): void {
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(IPC.transcriptsRecovered, recoveredDraftCount.snapshot())
  } catch {
    /* authenticated snapshot query can recover the current count */
  }
}
let commandMicActivationLeaseId: string | null = null
let commandSpeechCapture: CommandSpeechCapture | null = null
let voiceActions: ReturnType<typeof createVoiceActionsRuntime> | null = null
let revokeSpokenReplies: (() => void) | null = null
const conversation = createConversationWiring()
const { inputSessionAuthority, clearCommandMicLeaseTimer, armCommandMicLeaseTimeout } = createMainInputSessionWiring({
  voiceActions: () => voiceActions,
  conversation: () => conversation.runtime,
  revokeSpokenReplies: () => revokeSpokenReplies?.(),
  commandMicActivationLeaseId: () => commandMicActivationLeaseId,
  clearCommandMicActivationLeaseId: () => {
    commandMicActivationLeaseId = null
  },
  commandSpeechCapture: () => commandSpeechCapture,
  window: () => win
})
let meetingCaptureOwnerWebContentsId: number | null = null
let inputSessionContextRevision = 0
let inputSessionProfilePath: string | null = null
let inputPowerLifecycleHooksReady = false
function currentInputSessionContext(): { authSessionGeneration: number; contextRevision: number } {
  const profilePath = app.getPath('userData')
  if (inputSessionProfilePath !== profilePath) {
    inputSessionProfilePath = profilePath
    inputSessionContextRevision += 1
  }
  return { authSessionGeneration: authSessionGeneration(), contextRevision: inputSessionContextRevision }
}
const currentBrainContextOwner = createBrainContextOwner({ inputContext: currentInputSessionContext })
const micGate = createCommandMicAvailability({ requireAuth, getSettings, modelReady: parakeetModelReady })
const { availability: commandMicAvailability, refreshPresence } = micGate
const commandLeaseCurrentAndAllowed = commandLeaseGuard(commandMicAvailability, inputSessionAuthority)
const currentMainActivationFrame = mainActivationFrame(() => win)
const meetingStartActivationAuthority = new MeetingStartActivationAuthority({
  state: () => {
    const frame = currentMainActivationFrame()
    return {
      mainWebContentsId: frame?.webContentsId ?? null,
      mainFrameId: frame?.frameId ?? null,
      isWindowVisible: Boolean(win && !win.isDestroyed() && win.isVisible()),
      isAuthenticated: requireAuth(),
      isStartAllowed: !inputSessionAuthority.isClosing,
      currentUrl: win && !win.isDestroyed() ? win.webContents.getURL() : '',
      context: currentInputSessionContext()
    }
  }
})
const commandMicActivationAuthority = new CommandMicActivationAuthority({
  state: () => {
    const frame = currentMainActivationFrame()
    return {
      mainWebContentsId: frame?.webContentsId ?? null,
      mainFrameId: frame?.frameId ?? null,
      currentUrl: win && !win.isDestroyed() ? win.webContents.getURL() : '',
      isWindowVisible: Boolean(win && !win.isDestroyed() && win.isVisible()),
      isAuthenticated: requireAuth() && !inputSessionAuthority.isClosing,
      isParakeetSelected: commandMicAvailability().ok,
      context: currentInputSessionContext()
    }
  }
})
const commandSpeechOwnerFromEvent = commandSpeechOwnerResolver({
  authority: inputSessionAuthority,
  currentContext: currentInputSessionContext,
  requireAuth,
  mainFrame: currentMainActivationFrame,
  windowUrl: () => (win && !win.isDestroyed() ? win.webContents.getURL() : '')
})
commandSpeechCapture = new CommandSpeechCapture({
  isCurrent: (owner, sessionId) =>
    Boolean(
      win &&
        !win.isDestroyed() &&
        win.isVisible() &&
        commandLeaseCurrentAndAllowed(sessionId) &&
        owner.authSessionGeneration === currentInputSessionContext().authSessionGeneration &&
        owner.contextRevision === currentInputSessionContext().contextRevision &&
        commandMicActivationLeaseId === sessionId &&
        inputSessionAuthority.isEstablishedLease(owner, sessionId, 'speech')
    ),
  transcribe: async (samples) => {
    const sessionId = commandMicActivationLeaseId
    if (!sessionId || !commandLeaseCurrentAndAllowed(sessionId)) throw new Error('command_policy_blocked')
    await ensureParakeetModel()
    if (!commandLeaseCurrentAndAllowed(sessionId)) throw new Error('command_policy_blocked')
    return parakeetTranscribeDictation(samples)
  },
  ingestTranscript: (text) => {
    if (!voiceActions?.onTranscript(text)) getMetisCommandRuntime()?.ingestTranscript(text, 'command')
  },
  onStarted: commandConfirm.gestureStarted,
  onExpired: (sessionId) =>
    inputSessionAuthority.activeLease?.sessionId === sessionId && inputSessionAuthority.hardStop('cancelled'),
  onFinished: (sessionId, result) => voiceActions?.onSpeechFinished(sessionId, result)
})
const spokenRepliesWiring = createSpokenRepliesWiring({
  getSettings,
  meetingLive: () => isMeetingListening(),
  window: () => win,
  onReplyLifecycle: conversation.onReplyLifecycle
})
revokeSpokenReplies = spokenRepliesWiring.onOwnerRevoked
conversation.init({
  frameFromEvent: activationFrameFromEvent,
  mainFrame: currentMainActivationFrame,
  currentContext: currentInputSessionContext,
  getSettings,
  qaIdentity: QA_IDENTITY_BUILD,
  requireAuth,
  isClosing: () => inputSessionAuthority.isClosing,
  meetingReserved: () => isMeetingListening(),
  onboardingActive: onboardingExclusiveLive,
  window: () => win,
  availability: commandMicAvailability,
  authority: inputSessionAuthority,
  ensureParakeet: ensureParakeetModel,
  transcribe: parakeetTranscribeDictation
})
voiceActions = createVoiceActionsRuntime({
  spokenReplies: spokenRepliesWiring.runtime,
  qaIdentity: QA_IDENTITY_BUILD,
  getSettings,
  requireAuth,
  authority: inputSessionAuthority,
  activation: commandMicActivationAuthority,
  mainFrame: currentMainActivationFrame,
  window: () => win,
  onboardingActive: onboardingExclusiveLive,
  availability: commandMicAvailability,
  parakeet: { refreshPresence, ensure: ensureParakeetModel, release: parakeetRelease },
  speechBusy: () => isMeetingListening() || importJobs?.hasMemoryHeavyWork() === true,
  revealOwner: createOwnerReveal({ ensureWindow, reveal }),
  turns: createMainVoiceTurns({
    commandControl,
    authority: inputSessionAuthority,
    window: () => win,
    onOutcome: (outcome, turnId) => voiceActions?.notifyOutcome(outcome, turnId)
  })
})
const meetingMicCaptureAuthority = new MeetingMicCaptureAuthority({
  currentState: () => ({
    mainWebContentsId: win && !win.isDestroyed() ? win.webContents.id : null,
    isWindowVisible: Boolean(win && !win.isDestroyed() && win.isVisible()),
    isAuthenticated: requireAuth(),
    currentUrl: win && !win.isDestroyed() ? win.webContents.getURL() : '',
    context: currentInputSessionContext(),
    meetingStartedAt: inputSessionAuthority.hasMeetingReservation ? inputSessionAuthority.meetingStartedAt : null
  }),
  createCaptureId: () => randomUUID(),
  onRevoked: (owner, reason) => {
    if (!win || win.isDestroyed() || win.webContents.id !== owner.webContentsId) return
    try {
      win.webContents.send(IPC.meetingMicCaptureRevoked, {
        captureId: owner.captureId,
        startedAt: owner.startedAt,
        reason
      })
    } catch {
      /* the renderer teardown still releases Chromium-owned tracks */
    }
  }
})
const inputSessionLifecycleController = new InputSessionLifecycleController({
  ownerSession: ownerSessionLifecycle,
  inputSessionAuthority,
  meetingStartActivationAuthority,
  meetingMicCaptureAuthority,
  meetingMicCaptureRevokedChannel: IPC.meetingMicCaptureRevoked,
  incrementInputSessionContextRevision: () => {
    inputSessionContextRevision += 1
  },
  getWindow: () => win,
  getMeetingCaptureOwnerWebContentsId: () => meetingCaptureOwnerWebContentsId,
  setMeetingCaptureOwnerWebContentsId: (id) => {
    meetingCaptureOwnerWebContentsId = id
  },
  discardActiveLiveSpeakerSession,
  closeLiveSpeakerReceipt,
  setTrayRecording,
  setRecordingPowerSaveBlock,
  parakeetRelease,
  releaseSpeakerEmbedding
})
function hardStopInputSession(reason: import('@shared/input-session').InputSessionStopReason): void {
  inputSessionLifecycleController.hardStopInputSession(reason)
}

/** Fail closed if either OS lifecycle boundary cannot be observed. */
function installInputPowerLifecycleHooks(): boolean {
  return inputSessionLifecycleController.installInputPowerLifecycleHooks(
    (event, callback) => {
      if (event === 'suspend') powerMonitor.on('suspend', callback)
      else (powerMonitor as NodeJS.EventEmitter).on(event, callback)
    },
    (ready) => {
      inputPowerLifecycleHooksReady = ready
    },
    mainLog
  )
}

function revokeMeetingMicCaptureGrants(
  startedAt: number | null,
  reason: import('@shared/input-session').InputSessionStopReason
): void {
  meetingMicCaptureAuthority.revokeMeeting(startedAt, reason)
}

/** Hiding the overlay revokes only captures that have not completed post-gUM confirmation. */
function revokePendingMeetingMicCaptureGrants(reason: import('@shared/input-session').InputSessionStopReason): void {
  meetingMicCaptureAuthority.revokePending(reason)
}

function hardStopMeetingCapture(
  reason: import('@shared/input-session').InputSessionStopReason,
  speakerDisposition: 'close' | 'discard' = 'close'
): void {
  inputSessionLifecycleController.hardStopMeetingCapture(reason, speakerDisposition)
}

function noteIpcDenied(reason: 'no_window' | 'sender' | 'frame'): void {
  if (!shouldSampleIpcDeny()) return
  auditLog('security.ipc_denied', { reason })
}

/** Security: every privileged IPC handler must come from the main window's top frame.
 *  Compromised subframes, devtools, or unexpected webContents are rejected here. */
/** The exclusive onboarding window is the main window, even if `win` still points at another overlay. */
function rebindExclusiveMainWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  let senderUrl = ''
  let senderContentsId = -1
  try {
    senderUrl = event.sender.getURL()
    senderContentsId = event.sender.id
  } catch {
    return
  }
  const frame = event.senderFrame
  const host = BrowserWindow.fromWebContents(event.sender)
  const hostOk = !!host && !host.isDestroyed()
  let registeredWindowId: number | null = null
  let registeredContentsId: number | null = null
  if (win && !win.isDestroyed()) {
    registeredWindowId = win.id
    try {
      registeredContentsId = win.webContents.id
    } catch {
      registeredContentsId = null
    }
  }
  const decision = bindExclusiveMainWindow({
    exclusiveLive: onboardingExclusiveLive(),
    senderUrl,
    topFrame: !!frame && frame.parent === null,
    senderContentsId,
    hostWindowId: hostOk ? host.id : null,
    registeredWindowId,
    registeredContentsId
  })
  if (decision === 'adopt' && hostOk) win = host
}

function assertMainWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  rebindExclusiveMainWindow(event)
  if (!win || win.isDestroyed()) {
    noteIpcDenied('no_window')
    throw new Error('Main window not available')
  }
  let contents: Electron.WebContents
  try {
    contents = win.webContents
  } catch {
    noteIpcDenied('no_window')
    throw new Error('Main window not available')
  }
  const denial = mainWindowSenderDenial({
    windowReady: true,
    senderId: event.sender.id,
    mainContentsId: contents.id,
    sameSender: event.sender === contents,
    frame: event.senderFrame,
    mainUrl: () => contents.getURL()
  })
  if (denial === 'sender' || (event.sender !== contents && event.sender.id !== contents.id)) {
    noteIpcDenied('sender')
    throw new Error('IPC denied: sender is not the main window')
  }
  if (denial === 'frame') {
    noteIpcDenied('frame')
    throw new Error('IPC denied: not main frame')
  }
}

// Non-throwing twin of assertMainWindow for ipcMain.on listeners. Electron does not route a synchronous
// throw from a one-way listener back to its renderer; it becomes a main-process uncaught exception.
function isMainWindowSender(event: Electron.IpcMainEvent): boolean {
  rebindExclusiveMainWindow(event)
  try {
    assertMainWindow(event)
    return true
  } catch (error) {
    if (isMainWindowDenial(error)) return false
    throw error
  }
}

/** Native confirm dialog, sheeted onto the overlay while it exists. */
function showMessageBoxOnOverlay(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
}

function denyIfLimited(bucket: SecurityLimitBucket): boolean {
  const verdict = consumeSecurityLimit(bucket)
  if (verdict.ok) return false
  auditLog('security.rate_limited', { bucket })
  return true
}

/** brain:status/brain:read (pure reads) and brain:backfill/brain:intelligencePass/brain:field-decision
 *  (narrow, guarded writes — a backfill request, the Update Intelligence pass, and accepting or dismissing
 *  one already-`extracted` field the human reviewed) are ALSO callable from the Mantu Intelligence window's
 *  top frame; that preload exposes nothing beyond these (see src/preload/intelligence.ts). Every other
 *  privileged write stays main-window-only via assertMainWindow. */
function assertBrainReader(event: Electron.IpcMainInvokeEvent): void {
  const frame = event.senderFrame
  if (isIntelligenceSender(event.sender)) {
    if (!frame || frame.parent !== null) throw new Error('IPC denied: not main frame')
    return
  }
  assertMainWindow(event)
}

const importJobView = importJobsSnapshotIpc.createImportJobView(() => importJobs?.list() ?? [])

function publishAsrAssetsProgress(progress = asrAssetsProgress()): void {
  if (win && !win.isDestroyed()) {
    const payload: ImportAssetsProgress = {
      status: progress.status,
      progress: progress.progress,
      label: progress.label,
      error: progress.error
    }
    win.webContents.send(IPC.importAssetsProgress, payload)
  }
}

function publishImportJob(job: ImportJob): void {
  const view = importJobView(job)
  if (win && !win.isDestroyed()) win.webContents.send(IPC.importAudioProgress, { job: view })
  if (job.state === 'done' && !notifiedImportJobs.has(job.jobId) && Notification.isSupported()) {
    notifiedImportJobs.add(job.jobId)
    notifyImportComplete(job, () => reveal('notification-click', { focus: false }))
  }
}

function assertDecoderSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  if (!decoderWin || decoderWin.isDestroyed() || event.sender !== decoderWin.webContents) {
    throw new Error('IPC denied: sender is not the import decoder')
  }
  const frame = event.senderFrame
  if (!frame || frame.parent !== null || !decoderExpectedUrl || frame.url !== decoderExpectedUrl) {
    throw new Error('IPC denied: import decoder is not its expected main frame')
  }
}

// Non-throwing twin of assertDecoderSender, for use inside ipcMain.on listeners. A synchronous throw in an
// ipcMain.on handler isn't caught by Electron like an ipcMain.handle throw is — it escalates to a
// main-process uncaughtException, which brings up the app's fatal crash dialog. So .on listeners must
// reject unauthorized senders by returning, never by throwing.
function isDecoderSender(event: Electron.IpcMainEvent): boolean {
  if (!decoderWin || decoderWin.isDestroyed() || event.sender !== decoderWin.webContents) return false
  const frame = event.senderFrame
  if (!frame || frame.parent !== null || !decoderExpectedUrl) return false
  if (!sameFileDocument(frame.url, decoderExpectedUrl)) return false
  return true
}

function rejectSourceAck(error: Error): void {
  if (!sourceAck) return
  clearTimeout(sourceAck.timer)
  sourceAck.reject(error)
  sourceAck = null
}

function rejectDecoderReady(error: Error): void {
  const pending = decoderReadySlot.current
  if (!pending) return
  clearTimeout(pending.timer)
  decoderReadySlot.current = null
  pending.reject(error)
}
function waitForDecoderReady(): Promise<void> {
  return armDecoderReadyWait(decoderReadySlot)
}

async function closeImportDecoder(jobId: string): Promise<void> {
  const ffmpeg = ffmpegDecoders.get(jobId)
  if (ffmpeg) {
    ffmpeg.cancel()
    await ffmpeg.completed.catch(() => {})
    ffmpegDecoders.delete(jobId)
    return
  }
  if (!decoderWin || decoderJobId !== jobId) return
  const win = decoderWin
  closingDecoderJobId = jobId
  rejectSourceAck(new Error('Import decoder closed.'))
  rejectDecoderReady(new Error('Import decoder closed.'))
  // Null the singleton before destroy() finishes so pump() can start the next file. A late
  // 'closed' handler must not see these globals and fail the newer job.
  decoderWin = null
  decoderJobId = null
  decoderExpectedUrl = ''
  if (win.isDestroyed()) {
    closingDecoderJobId = null
    return
  }
  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      closingDecoderJobId = null
      resolve()
    }
    const timer = setTimeout(done, 2_000)
    win.once('closed', done)
    win.destroy()
    if (win.isDestroyed()) done()
  })
}

function bundledImportFfmpeg(): string | null {
  const resourcesDir = app.isPackaged ? process.resourcesPath : join(__dirname, '..', '..', 'resources')
  return bundledFfmpegPath(resourcesDir)
}

async function sendSourceChunk(jobId: string, bytes: Uint8Array, done: boolean): Promise<void> {
  if (!decoderWin || decoderWin.isDestroyed() || decoderJobId !== jobId)
    throw new Error('Import decoder is unavailable.')
  await new Promise<void>((resolveAck, rejectAck) => {
    const timer = setTimeout(() => {
      if (sourceAck?.jobId === jobId) sourceAck = null
      rejectAck(new Error('Import decoder did not acknowledge source audio.'))
    }, 30_000)
    sourceAck = { jobId, resolve: resolveAck, reject: rejectAck, timer }
    decoderWin!.webContents.send('import-decoder:source-chunk', { jobId, bytes, done })
  })
}

async function streamSourceToDecoder(job: ImportJob): Promise<void> {
  for await (const chunk of createReadStream(job.sourcePath, { highWaterMark: 1024 * 1024 })) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
    await sendSourceChunk(job.jobId, bytes, false)
  }
  await sendSourceChunk(job.jobId, new Uint8Array(0), true)
}

async function startImportDecoder(job: ImportJob): Promise<void> {
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(job.sourcePath)
  } catch {
    throw new Error('The selected recording is no longer available. Choose it again to restart the import.')
  }
  if (stat.size !== job.sourceSizeBytes || stat.mtimeMs !== job.sourceMtimeMs) {
    throw new Error('The selected recording changed after import started. Choose it again to restart.')
  }
  const skipThrough = decodeSkipThrough(job)
  const ffmpeg = bundledImportFfmpeg()
  if (ffmpeg) {
    // A transcription failure inside acceptDecodedChunk marks the job terminal and pumps the next FIFO
    // job synchronously (fail() -> pump() -> here), before this decoder's own onError callback — which
    // normally deletes the map entry — has had a chance to run. Reap any decoder whose job already
    // finished so it can't block the next job with a false "already active".
    for (const [id, stale] of ffmpegDecoders) {
      if (id === job.jobId) continue
      const staleState = importJobs?.get(id)?.state
      if (decoderSlotIsStale(staleState)) {
        stale.cancel()
        ffmpegDecoders.delete(id)
      }
    }
    if (ffmpegDecoders.size >= MAX_CONCURRENT_DECODES) throw new Error('Another audio decoder is already active.')
    // vad-v2 jobs: cursor counts WINDOWS (phase 2); a resume re-decodes the whole file (seconds of
    // ffmpeg) and the deterministic re-segmentation + window cursor skip the already-transcribed part.
    const decoder = startFfmpegDecode(ffmpeg, job.sourcePath, skipThrough, {
      onChunk: async (seq, samples) => {
        await importJobs?.acceptDecodedChunk(job.jobId, seq, 0, samples)
      },
      onProgress: async (pct) => {
        await importJobs?.reportProgress(job.jobId, pct)
      },
      onComplete: async (totalChunks) => {
        // Release the process slot before finishDecoding pumps the next FIFO job.
        ffmpegDecoders.delete(job.jobId)
        await importJobs?.releaseDecodeSlot(job.jobId)
        await importJobs?.finishDecoding(job.jobId, totalChunks)
      },
      onError: async (error) => {
        // A transcription failure inside onChunk (acceptDecodedChunk throwing) reaches here via the
        // decoder's own uncaught-rejection path with the ffmpeg child still alive and blocked on
        // write() (nothing is reading its stdout anymore) — cancel() kills it so it cannot leak as
        // an orphaned OS process. Read from the map rather than closing over `decoder` directly: in the
        // rare case spawn() itself throws synchronously, onError can fire before `decoder` is assigned.
        ffmpegDecoders.get(job.jobId)?.cancel()
        ffmpegDecoders.delete(job.jobId)
        await importJobs?.failDecoder(job.jobId, error.message)
      }
    })
    ffmpegDecoders.set(job.jobId, decoder)
    return
  }
  // MQA-090: the ffmpeg branch above reaps a finished job's decoder for exactly this reason, and the
  // hidden-window fallback needs the same reap. A transcription failure inside acceptDecodedChunk marks
  // its job terminal and pumps the next FIFO job synchronously (fail() -> pump() -> here) long before the
  // failing job's renderer learns of it and reports back through importDecoderFailed — which is the only
  // thing that would otherwise free this window. Without the reap the next queued job, and every job
  // behind it, dies with a false "Another audio decoder is already active."
  if (decoderWin && !decoderWin.isDestroyed() && decoderJobId && decoderJobId !== job.jobId) {
    const staleState = importJobs?.get(decoderJobId)?.state
    if (decoderSlotIsStale(staleState)) {
      await closeImportDecoder(decoderJobId)
    }
  }
  const listeningActive = isMeetingListening()
  if (listeningActive) throw new Error('Another audio decoder is already active.')
  if (decoderWin && !decoderWin.isDestroyed()) throw new Error('Another audio decoder is already active.')

  decoderJobId = job.jobId
  closingDecoderJobId = null
  decoderExpectedUrl = ''
  decoderWin = new BrowserWindow({
    title: 'Métis',
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/import-decoder.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: DEVTOOLS_ENABLED,
      backgroundThrottling: false,
      webSecurity: true
    }
  })
  const active = decoderWin
  active.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  active.webContents.on('will-navigate', (event) => event.preventDefault())
  active.on('closed', () => {
    // A cancelled job can be replaced immediately; a late close from its hidden window must not
    // tear down or fail the newer decoder that now owns these globals.
    if (decoderWin !== active || decoderJobId !== job.jobId) return
    const closedJobId = job.jobId
    decoderWin = null
    decoderJobId = null
    decoderExpectedUrl = ''
    rejectSourceAck(new Error('Import decoder closed.'))
    rejectDecoderReady(new Error('Import decoder closed.'))
    if (closedJobId && closingDecoderJobId !== closedJobId)
      catchFailDecoder(importJobs?.failDecoder(closedJobId, 'Audio decoder stopped unexpectedly.'), (message, error) =>
        mainLog.warn(message, error))
    closingDecoderJobId = null
  })
  active.webContents.on('render-process-gone', () => {
    if (decoderWin === active && decoderJobId === job.jobId) {
      closeImportDecoder(job.jobId)
      catchFailDecoder(importJobs?.failDecoder(job.jobId, 'Audio decoder stopped unexpectedly.'), (message, error) =>
        mainLog.warn(message, error))
    }
  })

  try {
    // Packaged imports must ignore a stale user-level Vite URL.
    const viteDev = devEnv('ELECTRON_RENDERER_URL')
    const decoderUrl = viteDev
      ? new URL('/decoder.html', viteDev).toString()
      : pathToFileURL(join(__dirname, '../renderer/decoder.html')).toString()
    decoderExpectedUrl = decoderUrl
    const ready = waitForDecoderReady()
    // Observe the rejection immediately so a loadURL/loadFile failure below can't surface as an
    // unhandled rejection before `await ready` runs; the real error still propagates at that await.
    ready.catch(() => {})
    if (viteDev) await active.loadURL(decoderUrl)
    else await active.loadFile(join(__dirname, '../renderer/decoder.html'))
    if (active.isDestroyed() || decoderWin !== active) throw new Error('Import decoder closed before it started.')
    await ready
    active.webContents.send('import-decoder:source-start', { jobId: job.jobId, skipThrough })
    await streamSourceToDecoder(job)
  } catch (error) {
    closeImportDecoder(job.jobId)
    throw error
  }
}

function importedTranscriptText(lines: ImportJob['lines']): string {
  // Diarization lands on line.name (enrolled profile or "Speaker N") — the recap prompt asks the model
  // to attribute by those labels, so erasing them here made every import look like one anonymous SPEAKER.
  return formatImportedTranscriptText(lines)
}

/** Text-side language name for one probe window's Parakeet decode, or null when inconclusive. */
function detectImportLanguage(text: string): string | null {
  return detectTextLanguage(text).lang ?? null
}

/**
 * MQA-235: the Plaud-style polish pass over a finished import's lines — stutter/punctuation cleanup,
 * never a paraphrase, per-line, order-preserving (src/main/polish.ts owns the prompt + strict parsing).
 *
 * Redaction rule, decided not defaulted: with `redactSensitive` ON, a cloud polish would ship the raw
 * transcript off-device, and redacting first would write REDACTED text into the saved transcript (the
 * polish output replaces the lines — unlike the recap, which only derives from them). So under
 * redaction the pass runs on-device or not at all. Fail-open everywhere: any fault keeps the raw lines.
 */
async function runImportPolish(lines: TranscriptLine[]): Promise<TranscriptLine[]> {
  const settings = getSettings()
  const allowed = narrowAllowedForCapability(settings, getAllowedProviders(), 'recap', [...CLI_PROVIDER_IDS, 'local'])
  const localReady =
    localEligibleFor({ mode: 'summary' }, settings, 'base', allowed) ||
    localFallbackEligibleFor({ mode: 'summary' }, settings, 'base', allowed)
  const cloudReady =
    (!allowed || allowed.includes(settings.provider)) &&
    (PROVIDERS[settings.provider]?.kind === 'cli'
      ? !!settings.cliConnected[settings.provider]
      : getApiKey(settings.provider).length > 0) &&
    (!requiresUserBaseUrl(settings.provider) || !!providerBaseUrl(settings.provider, settings))
  const candidates: ProviderId[] = settings.redactSensitive
    ? localReady
      ? (['local'] as ProviderId[])
      : []
    : [...(cloudReady ? [settings.provider] : []), ...(localReady ? (['local'] as ProviderId[]) : [])]
  if (!candidates.length) return lines

  const out = [...lines]
  const asPolish = (l: TranscriptLine): PolishLine => ({
    speaker: l.name || l.speaker,
    t: new Date(l.t).toISOString().slice(11, 19),
    text: l.text
  })
  // polishBatches slices are contiguous and ordered — track the running offset directly.
  let offset = 0
  // MQA-239: the org's known people/account names, so the polish can correct near-miss transcriptions
  // ("Coer" -> "Cohere") — the decode-time alternative was spiked and rejected (it splices names into
  // unrelated speech; see polish.ts). Capped small on purpose: a kitchen-sink list dilutes the rule.
  const entityNames = (() => {
    try {
      const s2 = getSettings()
      const people = listBrainEntities(s2, 'person').map((slug) => readBrainPerson(s2, slug)?.name)
      const accounts = listBrainEntities(s2, 'account').map((slug) => readBrainAccount(s2, slug)?.name)
      return Array.from(new Set([...people, ...accounts].filter((n): n is string => !!n))).slice(0, 60)
    } catch {
      return []
    }
  })()
  // Batches of 8, not the module default 24: live runs showed a 24-line French batch's JSON answer
  // (3000+ chars) frequently arrives truncated/malformed, and strict parsing rightly rejects it.
  // Short outputs parse; a batch that still fails is split in half and each half retried once, and
  // ONLY the finally-unparseable slice keeps its raw lines — one bad batch no longer costs the meeting.
  const polishOne = async (batch: PolishLine[]): Promise<string[] | null> => {
    const prompt = buildPolishPrompt(batch, entityNames)
    for (const provider of candidates) {
      const def = PROVIDERS[provider]
      const local = provider === 'local'
      const preManagedModel = local
        ? settings.localLlm.modelId
        : applyInteractiveGuardrail(
            provider,
            'base',
            resolveModelTier(
              provider,
              settings.providerModels,
              settings.providerModelsThinking,
              'base',
              settings.providerModelsDeep
            ) || def.defaultModel
          )
      const model =
        !local && def.kind !== 'cli'
          ? resolveManagedModel(settings, 'recap', provider, preManagedModel)
          : preManagedModel
      try {
        const raw = await new Promise<string>((resolvePolish, rejectPolish) => {
          let text = ''
          createStream({
            providerId: provider,
            kind: def.kind,
            apiKey: local ? '' : getApiKey(provider),
            baseURL: local ? undefined : providerBaseUrl(provider, settings),
            workspaceId: settings.dustWorkspaceId,
            model,
            temperature: 0,
            idleMs: 120_000,
            freshConversation: true,
            system:
              'You clean up raw speech-to-text transcript lines. Follow the instructions in the user message exactly and output only the JSON array.',
            // mode 'answer', deliberately: 'summary' makes userText() build a summarize-the-transcript
            // scaffold and DISCARD the prompt — both candidates answered an empty summary request
            // (cloudflare: "[", local: '["Summarize it as instructed."]'). 'answer' passes the prompt
            // through verbatim, which is the whole job here.
            req: { id: `import-polish-${Date.now()}`, mode: 'answer', prompt, history: [] },
            handlers: {
              onDelta: (delta) => {
                text += delta
              },
              onDone: () => resolvePolish(text),
              onError: (error) => rejectPolish(new Error(String(error)))
            }
          })
        })
        const cleaned = parsePolishResponse(raw, batch.length)
        if (cleaned) return cleaned
        mainLog.warn(
          `[polish] ${provider} answered but the response did not parse (len ${raw.length}): ${raw.slice(0, 160)}`
        )
      } catch (e) {
        mainLog.warn(`[polish] ${provider} failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return null
  }
  const applyCleaned = (cleaned: string[], at: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const next = cleaned[i]?.trim()
      if (next) out[at + i] = { ...out[at + i], text: next }
    }
  }
  for (const batch of polishBatches(lines.map(asPolish), 8)) {
    const cleaned = await polishOne(batch)
    if (cleaned) {
      applyCleaned(cleaned, offset, batch.length)
    } else if (batch.length > 1) {
      const mid = Math.ceil(batch.length / 2)
      const first = await polishOne(batch.slice(0, mid))
      if (first) applyCleaned(first, offset, mid)
      const second = await polishOne(batch.slice(mid))
      if (second) applyCleaned(second, offset + mid, batch.length - mid)
      if (!first || !second) mainLog.warn('[polish] a split batch still failed — its lines stay raw')
    } else {
      mainLog.warn('[polish] single-line batch unparseable — line stays raw')
    }
    offset += batch.length
  }
  auditLog('transcript.imported', { polished: true, lines: out.length })
  return out
}

const transcriptProviderDeps = () => ({
  getSettings,
  getApiKey,
  getAllowedProviders,
  operatorFundedProviders,
  operatorAskTransport,
  providerBaseUrl,
  redactSecrets,
  createStream,
  refreshDustAuth: makeRefreshDustAuth,
  logWarn: (message: string) => mainLog.warn(message),
  getPolicy: () => getActiveModelPolicy(getSettings())
})
async function runImportedRecap(job: ImportJob): Promise<string | undefined> {
  return runImportedRecapJob(job, transcriptProviderDeps())
}

function wireIntelligenceIndexWork(): void {
  setIntelligenceIndexWork((reason) =>
    startIntelligenceWork(
      {
        list: listMeetingsNeedingRecap,
        generate: (meeting) =>
          runImportedRecap({
            jobId: `index-${meeting.file}`,
            lines: meeting.lines,
            mode: meeting.mode
          } as ImportJob),
        save: (file, recap, status) => updateMeetingRecap(getSettings(), file, recap, status),
        backfill: requestBackfillRun,
        logFailure: (error) => mainLog.error('[intelligence-index] recap failed:', error)
      },
      reason
    )
  )
}

function initializeImportJobs(): void {
  if (importJobs) return
  wireIntelligenceIndexWork()
  importJobs = new ImportJobManager({
    store: new EncryptedImportJobStore(getSettings),
    onDecodeAdmission: async (_job, memory) => {
      // This is the actual decoder-admission point, not setup or queue time. Reserve the optional tier
      // only when its full digest verification and current hardware gate both pass; otherwise select base.
      let highTierVerified = false
      if (
        getSettings().asrEngine !== 'parakeet' &&
        hasHighMemoryWhisperImportHeadroom(memory.totalMemoryBytes, memory.freeMemoryBytes)
      ) {
        try {
          highTierVerified = await isHighTierAsrModelReady()
        } catch {
          // Unreadable optional files are indistinguishable from unavailable ones for admission purposes.
        }
      }
      highMemoryWhisperImportReserved = highTierVerified
      await setWhisperImportTierAdmission(memory.totalMemoryBytes, memory.freeMemoryBytes, highTierVerified)
    },
    decode: (job) => {
      // One reset per job, at decode start — a new import must never inherit the previous one's
      // converged language (same reasoning as the live worker's session-start resetFollow).
      resetImportLanguageFollow(getSettings().asrLanguage)
      return startImportDecoder(job)
    },
    transcribe: async (samples, opts) => {
      const engine = getSettings().asrEngine
      if (engine === 'parakeet') {
        await ensureParakeetModel()
        return parakeetTranscribe(samples)
      }
      // 'whisper' and 'apple' both route to the bundled Whisper transcriber for imports. Apple's
      // SFSpeechRecognizer sidecar (apple-speech.ts) is a per-call, lazily-spawned, macOS-only process
      // built for live Listen's streaming windows, not a batch decoder — using Whisper for imports on
      // every platform (including when the live engine is 'apple') is the honest cross-platform choice
      // rather than making imports mac-only or silently changing accuracy profile by OS.
      try {
        // Probe hook: whisperImportTranscribe calls this at most once per job (auto language, window 1
        // only — see probeLanguage in whisper-import.ts) to pin the recording's language off a Parakeet
        // decode of that same first window, before whisper-base's own unreliable per-window auto-detect
        // gets a chance to hallucinate a wrong one. Wired here rather than inside whisper-import.ts so
        // that module stays decoupled from parakeet.ts — a plain callback, easy to fake in tests.
        // MQA-235: the manager's whole-recording majority vote outranks both the per-window guess and
        // the single window-0 probe (a greeting in the other language mis-pinned a whole meeting on
        // 2026-08-05). The user's explicit Settings pin still outranks the vote.
        const userPin = getSettings().asrLanguage
        const language = userPin !== 'auto' ? userPin : (opts?.language ?? 'auto')
        return await whisperImportTranscribe(samples, language, async (probeSamples) => {
          await ensureParakeetModel()
          return parakeetTranscribe(probeSamples)
        })
      } catch (err) {
        // An engine choice must never fail an import (T14 guardrail). Whisper's Node runtime can be
        // unavailable for packaging reasons on a given platform (its transformers backend needs native
        // addons — e.g. sharp ships per-OS binaries); Parakeet's sherpa addon is provisioned per target
        // by the build gates, so it is the reliable floor. One warn, then degrade — worse language
        // routing beats a dead import.
        mainLog.warn(
          `[import] whisper transcriber unavailable, falling back to Parakeet: ${err instanceof Error ? err.message : String(err)}`
        )
        await ensureParakeetModel()
        return parakeetTranscribe(samples)
      }
    },
    // MQA-235: one language-ID vote sample — Parakeet decodes the window (language-agnostic), text-side
    // lang-id classifies it. Same signal probeLanguage uses, but the manager votes across windows spread
    // over the whole recording instead of trusting window 0.
    probeLanguageName: async (samples) => {
      try {
        await ensureParakeetModel()
        const text = await parakeetTranscribe(samples)
        if (text.trim().split(/\s+/).filter(Boolean).length < 4) return null
        return detectImportLanguage(text)
      } catch {
        return null
      }
    },
    // Each manager-admitted fresh attempt owns one exact keyed session. A stale callback cannot label,
    // finalize, or dispose a replacement attempt that happens to reuse the same durable job ID.
    beginSpeakers: beginImportSpeakers,
    speakerFor: async (samples, attempt) =>
      personNameForMeeting(
        spokenSpeakerName(await labelThemAudio(samples, captureImportSpeakerKey(attempt), 'import')),
        getSettings().profile,
        'them'
      ),
    finalizeSpeakers: finalizeImportSpeakers,
    disposeSpeakers: disposeImportSpeakers,
    // Polish is skipped on import: sequential batches of 8 with a 120s idle made one meeting take
    // forever before the summary. Recap writes first. Cheap polish can be run later if needed.
    // Free the ASR and speaker helpers' model memory between imports; the next job spawns fresh children.
    // Import idle may start one Intelligence pass (not a BrainView mount timer).
    onIdle: () => {
      // Keep the high-tier reservation until the killed utility process actually exits. Killing it only
      // requests termination; clearing this marker earlier would let unattended local work overlap its
      // still-resident 1.61 GB model.
      void stopWhisperHost()
        .catch((e) => mainLog.warn('[whisper-host] could not stop after import idle:', e))
        .finally(() => {
          highMemoryWhisperImportReserved = false
        })
      // A live meeting may share the Parakeet helper after the import queue empties. Do not tear it
      // down out from under that owner; if listening begins during release, the generation gate makes
      // the first live request wait for the exact old child exit before starting a replacement.
      if (!isMeetingListening()) {
        void parakeetRelease().catch((e) => mainLog.error('[parakeet] import-idle release failed:', e))
        void releaseSpeakerEmbedding('import').catch((e) =>
          mainLog.error('[speaker-embedding] import-idle release failed:', e)
        )
      }
      void runIntelligenceIndex('import-idle').catch((e) =>
        mainLog.error('[intelligence-index] import-idle pass failed:', e)
      )
    },
    ...createImportMeetingWriteAdapters({ getSettings, saveMeeting, updateMeetingRecap }),
    deleteMeeting,
    enqueueIngest,
    recordMeetingSummarized,
    recordTimeSavedNote: (words, file) => {
      const mins = estimateNoteTakingMinutes(words)
      if (mins > 0) appendTimeSavedEvent({ kind: 'note-taking', estimatedMinutes: mins, ids: { meeting: file } })
    },
    generateRecap: runImportedRecap,
    onChange: publishImportJob,
    onCancel: closeImportDecoder,
    personaMode: () => getSettings().mode,
    newId: randomUUID,
    concurrency: MAX_CONCURRENT_DECODES
  })
  const speechPackBlocked = resolveLocalSpeechPackPolicy(getSettings(), getAdminLocalSpeechPackPolicy()) === 'blocked'
  if (!speechPackBlocked) {
    void ensureImportAsrAssets((pct) => {
      publishAsrAssetsProgress({ ...asrAssetsProgress(), progress: pct / 100 })
    }).catch((err) => {
      mainLog[(err as { code?: string } | null)?.code === 'ASR_SPEECH_PACK_NOT_READY' ? 'info' : 'warn']('[asr-assets] background ensure failed:', err instanceof Error ? err.message : err)
      publishAsrAssetsProgress()
    })
  }
}

function getImportJobs(): ImportJobManager {
  initializeImportJobs()
  if (!importJobs) throw new Error('Audio import service is unavailable.')
  return importJobs
}

// An update never relaunches over a meeting, dictation, voice conversation, desktop task or audio import (G86).
const updateDeps = createUpdaterDeps({
  meetingReserved: () => inputSessionAuthority.hasMeetingReservation,
  captureActive: captureActiveForWindowRestart,
  leasePurpose: () => inputSessionAuthority.activeLease?.purpose ?? null,
  importStates: () => importJobs?.list().map((job) => job.state) ?? []
})

/**
 * MQA-062: a CLI provider holds no key of ours, so a credential rejection from one means the LOCAL CLI
 * session ended (`claude logout`, an expired CLI OAuth, an uninstalled binary) — not that a key needs
 * re-entering. `cliConnected` was otherwise write-once: only the user's own Disconnect button ever cleared
 * it, so providerReady below, the Bar's setup CTA and attempt()'s ineligible chain all kept reporting a
 * dead CLI as connected for the rest of the app's life while every ask spawned it and failed. Retiring the
 * flag hands the user back the Connect card and the CTA, and costs one "Reconnect" click in the rare case
 * the session was really still fine. No-op for API-key providers, whose verdict is provider-health's job.
 */
function retireCli(provider: ProviderId, message: string): void {
  if (PROVIDERS[provider].kind !== 'cli' || !isAuthFailure(message)) return
  const s = getSettings()
  if (!s.cliConnected[provider]) return
  const nextConnected = { ...s.cliConnected, [provider]: false }
  setSettings({
    cliConnected: nextConnected,
    lastClickedCli: nextLastClickedCli(s.lastClickedCli, provider, nextConnected)
  })
  mainLog.warn(`[cli] ${provider} rejected our credentials — marking it disconnected`)
}

/**
 * MQA-062: retiring on a credential rejection only fires once the user has already ASKED something and
 * watched it fail. Until then Settings shows the card as Connected/Active, providerReady is true and the
 * Bar's setup CTA stays hidden — the app asserting a session it has not checked. Dust's rule for this
 * exact credential class (renderer/lib/dust-live-check.ts) is that opening Settings must verify the real
 * session rather than trust "already connected"; this is that check for the two CLI providers, run once
 * at startup and whenever the AI settings tab opens.
 *
 * Throttled per provider because the probe spawns a (cheap, zero-token) child process and the settings
 * panel can be opened repeatedly. Only an explicit 'signed-out' or 'missing' retires the flag — a
 * weekly-limit stays connected. See checkCliSession on why 'unknown' must change nothing.
 */
const CLI_SESSION_RECHECK_MS = 60_000
const cliSessionCheckedAt = new Map<ProviderId, number>()
let cliSessionSweep: Promise<void> | null = null

async function verifyCliSessions(now = Date.now()): Promise<void> {
  // Single-flighted: startup and a settings-panel open can land together, and two concurrent sweeps
  // would spawn the probe twice for the same provider.
  if (cliSessionSweep) return cliSessionSweep
  cliSessionSweep = (async () => {
    // Never reject. One caller is a bare `void verifyCliSessions()` in a boot job, and an async body with no
    // guard is precisely how a transient settings-read failure becomes an unhandledRejection — which
    // onFatal turns into a crash-*.log and an `app.crash` audit entry for something that crashed nothing.
    // Same guarded shape startMeetingPoller uses, and for the same reason.
    try {
      for (const provider of PROVIDER_IDS) {
        if (PROVIDERS[provider].kind !== 'cli') continue
        if (!getSettings().cliConnected[provider]) continue
        const last = cliSessionCheckedAt.get(provider) ?? 0
        if (now - last < CLI_SESSION_RECHECK_MS) continue
        cliSessionCheckedAt.set(provider, now)
        const verdict = await checkCliSession(provider)
        if (verdict !== 'signed-out' && verdict !== 'missing') continue
        const s = getSettings()
        if (!s.cliConnected[provider]) continue // disconnected by the user while the probe ran
        const nextConnected = { ...s.cliConnected, [provider]: false }
        setSettings({
          cliConnected: nextConnected,
          lastClickedCli: nextLastClickedCli(s.lastClickedCli, provider, nextConnected)
        })
        mainLog.warn(`[cli] ${provider} is no longer signed in — marking it disconnected`)
      }
    } catch (error) {
      mainLog.warn(
        '[cli] session verification could not complete:',
        error instanceof Error ? error.message : String(error)
      )
    }
  })().finally(() => {
    cliSessionSweep = null
  })
  return cliSessionSweep
}

let loginItemOpenAtLoginCache: boolean | null = null

function refreshLoginItemOpenAtLoginCache(): boolean | null {
  try {
    return (loginItemOpenAtLoginCache = app.getLoginItemSettings().openAtLogin)
  } catch {
    return null
  }
}

const publicLoginItemOpenAtLogin = (s: Settings): boolean => loginItemOpenAtLoginCache ?? s.launchAtLogin

function reconcileLaunchAtLogin(): boolean {
  const setOs = (openAtLogin: boolean): void => app.setLoginItemSettings({ openAtLogin })
  return reconcileLoginItem({ want: getSettings().launchAtLogin, readOs: refreshLoginItemOpenAtLoginCache, setOs })
}

function publicSettings(): PublicSettings {
  const s = getSettings()
  const loginItemOpenAtLogin = publicLoginItemOpenAtLogin(s)
  // Active provider is usable: key present AND any provider-specific setup done (Dust needs a workspace +
  // a chosen base agent; custom needs an https base URL). Drives the add-key CTA so it only shows when the
  // app genuinely can't answer yet — not when a key for a DIFFERENT provider exists.
  const activeDef = PROVIDERS[s.provider]
  // Org allowlist (null = unrestricted) — the SAME source of truth askStart's attempt()/failover() enforce
  // at request time. Folding it in here keeps UI readiness from drifting out of sync with what's actually
  // allowed to answer (previously a blocked provider could show "ready" with no setup CTA, then reject
  // every ask).
  const allowed = narrowAllowedForCapability(s, getAllowedProviders(), 'askChat', [...CLI_PROVIDER_IDS, 'local'])
  const funded = operatorFundedProviders()
  const managedVisionReady = (p: ProviderId): boolean =>
    !hasApiKey(p) &&
    funded.includes(p) &&
    !!operatorVisionModel(
      p,
      resolveModelTier(p, s.providerModels, s.providerModelsThinking, 'base', s.providerModelsDeep)
    )
  const providerVisionReady = (p: ProviderId): boolean =>
    p === 'dust'
      ? dustSelectedAgentVision(s.providerModels.dust)
      : hasApiKey(p) || PROVIDERS[p].kind === 'cli'
        ? PROVIDERS[p].vision
        : managedVisionReady(p)
  const providerReady =
    ((!allowed || allowed.includes(s.provider)) &&
      (activeDef.kind === 'cli'
        ? !!s.cliConnected[s.provider]
        : hasApiKey(s.provider) &&
          (s.provider === 'dust'
            ? !!s.dustWorkspaceId.trim() && !!s.providerModels.dust
            : s.provider === 'custom'
              ? /^https:\/\//i.test(s.customBaseUrl) && !!s.providerModels.custom
              : // Cloudflare ships a default model but NO endpoint (the operator's own Worker), so the
                // https URL is the whole extra setup step. Unlike Custom it needs no model check —
                // resolveModelTier always yields the registry default.
                s.provider === 'cloudflare'
                ? /^https:\/\//i.test(s.cloudflareBaseUrl)
                : true))) ||
    nextAskRoute({
      cliConnected: s.cliConnected,
      lastClickedCli: s.lastClickedCli,
      allowed,
      fundedProviders: operatorFundedProviders()
    }).tier !== 'fail'
  // Métis Local readiness (PLAN.md §4.3) — task-independent base, then one per in-scope task. Derived by
  // local-routing.ts's localBaseReady() so this snapshot and the live routing decision (attempt()/
  // pickFailover below) can never drift apart.
  const localReady = localBaseReady(s, allowed)
  // routingMode:'local' is a standing opt-in for every in-scope mode (see localPrimaryEligibleFor) —
  // the per-task useFor toggles are only required under 'auto'. Without this, Settings → Routing mode
  // → Local left the readiness chips and requireProvider() gates claiming Local was off.
  const routingLocal = resolveRoutingMode(s) === 'local'
  const localSuggestReady = localReady && (s.localLlm.useFor.suggest || routingLocal)
  const localSummaryReady = localReady && (s.localLlm.useFor.summary || routingLocal)
  const localVisionReady = localReady && (s.localLlm.useFor.vision || routingLocal)
  // "Local as safety net" is live: with zero cloud/CLI configured, meeting indexing and — through the
  // absolute floor — asks of ANY mode still run on-device (askStart's fallback seams + brain/ingest.ts's
  // last-resort candidate). Surfaced so renderer readiness gates match what routing will actually do:
  // this one flag is what tells the renderer not to demand an API key it does not need (MQA-242).
  const localFallbackReady = localReady && s.localLlm.fallback
  return {
    ...redactCredentialSettings(s), // every secret in the inventory is blanked; presence flags follow below
    // Wave-8 reads profileName. The stored display name is profile.name; blank stays null.
    profileName: profileNameFromSettings(s),
    operatorConfigured: operatorManaged(s),
    operatorReporting: operatorReportingSnapshot().status,
    operatorLegacyCredentialConfigured: !!s.operatorIngestSecret.trim(),
    hasApiKey: hasApiKey(s.provider),
    // Reflect the value actually applied to the window, not the raw stored setting — otherwise a dev
    // process running with ASKTOTO_DISABLE_CP would show "Content protection: On" in Settings while
    // capture protection is really off.
    contentProtection: contentProtectionOn(),
    // Same rule for the stronger switch: the Privacy toggle must show what capture actually obeys.
    privateView: privateViewOn(),
    // MQA-261: does a shipped key exist to fall back on? The renderer pairs this with
    // hasKeys.cloudflare to decide whether to offer a restore — available AND not currently stored.
    embeddedCloudflareKeyAvailable: embeddedCloudflareKeyAvailable(),
    providerReady,
    // gates screen-ask so shots never hit a non-vision model — ORs localVisionReady so a local-only setup
    // (no cloud provider configured at all) still counts as vision-ready. localFallbackReady counts too:
    // askStart's zero-config safety net routes a keyless vision ask to the on-device model.
    visionReady: (providerReady && providerVisionReady(s.provider)) || localVisionReady || localFallbackReady,
    // "Some configured provider can read images" — not necessarily the ACTIVE one. Mirrors the failover
    // candidate test (~1287): a keyed/CLI-connected provider with vision. Lets the renderer route a
    // screen-ask/quick-action to capture even when the active provider (e.g. Dust) is text-only, because
    // the main process transparently fails the vision turn over to this provider instead of dead-ending.
    // ORs localVisionReady for the same local-only-setup reason as visionReady above.
    // Dust's vision capability depends on the selected agent's underlying model, not the static
    // PROVIDERS.dust.vision flag (same distinction askStart's providerVisionOk makes) — consult
    //     dustSelectedAgentVision for Dust so a vision-capable Dust agent isn't hidden behind a stale flag.
    visionAvailable:
      (Object.keys(PROVIDERS) as ProviderId[]).some(
        (p) =>
          providerVisionReady(p) &&
          (!allowed || allowed.includes(p)) &&
          (PROVIDERS[p].kind === 'cli' ? !!s.cliConnected[p] : hasApiKey(p) || operatorFundedProviders().includes(p)) &&
          // A key alone is not reachability. Cloudflare (and custom) answer at an endpoint the operator
          // supplies, so a stored METIS_PROXY_KEY with no Worker URL yet is a provider that can never be
          // reached — and advertising vision on it makes the app CAPTURE THE USER'S SCREEN, and prewarm
          // more captures, for a request that cannot be sent. Same gate providerReady already applies.
          (managedVisionReady(p) || !requiresUserBaseUrl(p) || !!providerBaseUrl(p, s))
      ) ||
      localVisionReady ||
      localFallbackReady,
    localReady,
    localSuggestReady,
    localSummaryReady,
    localVisionReady,
    localFallbackReady,
    // MQA-004: the honest counterpart to providerReady — which providers actually REJECTED their
    // credentials recently, so the UI can say "your key stopped working" instead of claiming ready.
    unhealthyProviders: unhealthyProviders(),
    lastFailover: withParkReason(lastFailoverNotice),
    // Background on-device screen pre-analysis can actually run. Asked of the ENGINE, never recomputed
    // here: the old `s.backgroundScreenContext && localReady` copy missed the macOS OCR engine (Settings
    // said "not running" while it captured every 6s) and could not see a dead foreground watcher at all.
    backgroundScreenReady: screenPreprocess.canRun(),
    ocrAvailable: screenOcr.availability().state === 'available',
    // Live sidecar process state (distinct from localReady's eligibility check) — drives the Local AI
    // card's status line only. localRuntimeState is the precise tri-state (stopped/starting/running/
    // unavailable) so the card can distinguish a normal idle stop from a session-long 'unavailable'
    // lockout; localRuntimeRunning is kept for existing boolean consumers.
    localRuntimeRunning: localRuntime.isRunning(),
    localRuntimeState: localRuntime.getState(),
    hasKeys: hasKeysMap(),
    ...encryptionView(),
    resolvedMeetingsFolder: resolveMeetingsFolder(s),
    managedKeys: getLockedKeys(),
    envKeys: getEnvKeyProviders(),
    loginItemOpenAtLogin,
    version: app.getVersion(),
    allowedProviders: allowed, // org allowlist (null = unrestricted); surfaced so the picker matches enforcement
    modelPolicyCapabilities: modelPolicyCapabilitiesForSettings(s),
    localSpeechPack: resolveLocalSpeechPackPolicy(s, getAdminLocalSpeechPackPolicy())
  }
}

/** Wiped-profile / mid-tour: exclusive fullscreen owns the display until onboardingDone. */
function onboardingExclusiveLive(): boolean {
  try {
    return !getSettings().onboardingDone
  } catch {
    // Fail closed to exclusive — parking Hide/Island 8×2 then jumping is the flash.
    return true
  }
}

/**
 * Build the trusted overlay URL for both first navigation and renderer-crash recovery. Re-evaluate
 * onboarding at each navigation: a renderer can die during the exclusive tour, while completing the
 * tour before a later crash must still return to the ordinary overlay.
 */
function overlayRendererUrl(): string {
  let rendererUrl = devEnv('ELECTRON_RENDERER_URL') ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const params = new URLSearchParams()
  const onboardingLive = onboardingExclusiveLive()
  if (onboardingLive) params.set('exclusiveOnboarding', '1')
  if (!onboardingLive && postOnboardingDestination === 'settings') {
    params.set('view', 'settings')
    params.set('tab', 'ai')
  }
  const demo = devEnv('ASKTOTO_DEMO')
  if (demo) params.set('demo', demo)
  if (!params.size) return rendererUrl

  const url = new URL(rendererUrl)
  for (const [key, value] of params) url.searchParams.set(key, value)
  rendererUrl = url.href
  return rendererUrl
}

/**
 * Constructor `transparent` cannot be flipped later (Electron 39). Exclusive must be created
 * opaque; overlay after onboardingDone must be created transparent. Recreate when they disagree.
 */
let overlayWindowTransparent = true
let emittedAppStarted = false
// M2-0006: set once, at the same point app.started fires — will-quit calls observability.shutdownClean()
// on it, and it is meaningless before that first createWindow() has run.
let observability: RunObservability | null = null
let bootWorkGate: BootWork | null = null
/** Consumed by the next transparent window created when Act 6 finishes. Never persisted. */
let postOnboardingDestination: 'answer' | 'settings' = 'answer'
const ONBOARDING_EXIT_FALLBACK_MS = 5_000
let completedOnboardingExitFallback: { overlay: BrowserWindow; timer: ReturnType<typeof setTimeout> } | null = null

function leaveExclusiveOsFullscreen(w: BrowserWindow): void {
  try {
    if (typeof w.isSimpleFullScreen === 'function' && w.isSimpleFullScreen()) w.setSimpleFullScreen(false)
    if (typeof w.isKiosk === 'function' && w.isKiosk()) w.setKiosk(false)
  } catch {
    /* headless */
  }
}

/** Seal Goldberg in the live renderer before exclusive destroy / park. */
function lockOnboardingAudioInRenderer(w: BrowserWindow | null): void {
  if (!w || w.isDestroyed()) return
  try {
    void w.webContents.executeJavaScript(
      `window.dispatchEvent(new Event(${JSON.stringify(ONBOARDING_AUDIO_LOCK_EVENT)}))`
    )
  } catch {
    /* headless / already gone */
  }
}

/** Destroy the current overlay and build one whose constructor chrome matches onboardingExclusiveLive(). */
function recreateOverlayWindow(): void {
  hardStopInputSession('owner-replaced')
  stopExclusiveBoundsWatch()
  stopExclusiveBoundsEventGuard()
  const dying = win
  if (!dying || dying.isDestroyed()) {
    win = null
    createWindow()
    return
  }

  // Keep `win` pointing at the retiring trusted renderer until its `closed` event. A few renderer
  // invokes can already be in Electron's queue when the onboarding constructor swap starts; clearing
  // the owner first turns those harmless, already-authorized reads into noisy IPC-denied errors. The
  // existing `closed` listener clears `win` before this listener runs, so the replacement still starts
  // only after the old renderer is gone and every new IPC must pass the normal sender check.
  let recreated = false
  const finishRecreate = (): void => {
    if (recreated) return
    recreated = true
    if (win === dying) win = null
    createWindow()
  }
  dying.once('closed', finishRecreate)
  rememberRetiringOverlaySender(dying)
  lockOnboardingAudioInRenderer(dying)
  leaveExclusiveOsFullscreen(dying)
  try {
    dying.destroy()
  } catch {
    // BrowserWindow.destroy can report an already-closing window. Do not leave the app with no
    // recovery path; the guarded finisher is idempotent if `closed` arrives immediately afterward.
    finishRecreate()
  }
}

/** Cover a transparent overlay with the opaque onboarding stage before retiring it, so replay cannot flash desktop. */
function replaceTransparentOverlayWithExclusiveOnboarding(): void {
  hardStopInputSession('owner-replaced')
  const dying = win
  if (!dying || dying.isDestroyed()) {
    win = null
    createWindow()
    return
  }

  // Replay must cover the display that contains the retiring Settings overlay, not whichever monitor
  // happens to hold the cursor. Otherwise a cursor on a second monitor can make the old display flash.
  let replacementDisplay: Electron.Display
  try {
    replacementDisplay = screen.getDisplayMatching(dying.getBounds())
  } catch {
    replacementDisplay = screen.getPrimaryDisplay()
  }
  // A retiring overlay may still own an earlier onboarding watcher. Stop it before constructing the
  // successor; never stop again after createWindow(), because that successor needs its own clamp repair.
  stopExclusiveBoundsWatch()
  stopExclusiveBoundsEventGuard()
  // BrowserWindow construction/show is synchronous enough to paint the opaque stage before the old
  // transparent rail can disappear. This is intentionally not the generic recreate path: the inverse
  // handoff after onboarding still waits for the exclusive window to close before revealing a small overlay.
  const previousTransparent = overlayWindowTransparent
  const previousWindowState = {
    currentWidth,
    lastBarHeight,
    chrome: readOverlayChrome(),
    userAnchor: userAnchor.save(),
    postOnboardingDestination
  }
  win = null
  try {
    createWindow(replacementDisplay)
    const replacement = win as BrowserWindow | null
    if (
      !replacement ||
      replacement.isDestroyed() ||
      !coversExclusiveOnboardingDisplay(replacement, replacementDisplay)
    ) {
      throw new Error('Opaque onboarding replacement did not cover the display.')
    }
  } catch {
    // This runs from a one-way IPC event. A native BrowserWindow failure must leave the existing
    // Settings surface usable instead of escaping as an uncaught main-process exception. The user can
    // retry replay after the compositor recovers; the durable setting is restored to match the live UI.
    const replacement = win as BrowserWindow | null
    win = dying
    overlayWindowTransparent = previousTransparent
    currentWidth = previousWindowState.currentWidth
    lastBarHeight = previousWindowState.lastBarHeight
    applyOverlayChrome({ type: 'restore-session', ...previousWindowState.chrome })
    userAnchor.restore(previousWindowState.userAnchor)
    postOnboardingDestination = previousWindowState.postOnboardingDestination
    stopExclusiveBoundsWatch()
    try {
      if (replacement && replacement !== dying && !replacement.isDestroyed()) replacement.destroy()
    } catch {
      /* already gone */
    }
    try {
      if (!getSettings().onboardingDone) setSettingsWithSpeakerPolicy({ onboardingDone: true })
      notifySettingsChanged()
    } catch {
      /* preserve the still-usable window even if a locked profile refuses the rollback */
    }
    mainLog.error('[onboarding] replay replacement failed; keeping the existing Settings window')
    auditLog('app.recovery', { kind: 'onboarding-replay-replacement-failed' })
    return
  }
  // The successor is now visible, opaque, and edge-to-edge. Only now retire work owned by the transparent
  // renderer; if construction fails above, the existing Settings surface and its work remain intact.
  stopOverlayCursorWatch()
  rememberRetiringOverlaySender(dying)
  lockOnboardingAudioInRenderer(dying)
  leaveExclusiveOsFullscreen(dying)
  commandControl.revokeForLifecycleEvent('window_replaced')
  clearCompletedOnboardingExitFallback(dying)
  abortAllAskStreams(streams)
  const dyingWebContents = dying.webContents
  invalidateCloudSttOwner({ window: dying, webContents: dyingWebContents, webContentsId: dyingWebContents.id })
  try {
    dying.destroy()
  } catch {
    /* the opaque replacement is already live; the retiring window will close through its lifecycle hook */
  }
}

/** Exclusive hero hold, Settings glass, or transparent rest. Hide park is opacity 0. */
function applyOverlaySurfaceChrome(): void {
  if (!win || win.isDestroyed()) return
  const chrome = skipUnchangedChrome(win) // runs on every reveal, park and surface change
  if (onboardingExclusiveLive()) {
    try {
      chrome.setBackgroundColor(EXCLUSIVE_ONBOARDING_BACKGROUND)
      chrome.setOpacity(1)
    } catch {
      /* headless */
    }
    return
  }
  if (settingsSurfaceOpen()) {
    try {
      applySettingsSurfaceChrome(chrome)
    } catch {
      /* headless */
    }
    return
  }
  try {
    const layout = parkLayoutForDisplay(liveOverlayLayout(), screen.getDisplayMatching(win.getBounds()))
    applyRestChrome(chrome, OVERLAY_REST_BACKGROUND, hideParkWindowOpacity(layout, islandResting() && !isMinimized()))
  } catch {
    /* headless */
  }
}

/** Hide/island park at bounds.y. Re-assert if darwin clamped into workArea.y≈39. Right-edge: applyRightEdgeBounds. */
function commitParkedOverlayBounds(park: { x: number; y: number; width: number; height: number }): void {
  if (!win || win.isDestroyed()) return
  const display = screen.getDisplayMatching(park)
  if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') {
    applyRightEdgeBounds('rest', display)
    return
  }
  win.setBounds(park, false)
  try {
    const after = win.getBounds()
    if (after.x !== park.x || after.y !== park.y) win.setPosition(park.x, park.y, false)
  } catch {
    /* headless */
  }
}

function stopExclusiveBoundsWatch(): void {
  if (!exclusiveBoundsWatchTimer) return
  clearInterval(exclusiveBoundsWatchTimer)
  exclusiveBoundsWatchTimer = null
}

function stopExclusiveBoundsEventGuard(): void {
  exclusiveBoundsEventGuard?.stop()
  exclusiveBoundsEventGuard = null
}

/** Native move/resize events can clamp the opaque stage long after the two-second startup watch expires. */
function ensureExclusiveBoundsEventGuard(w: BrowserWindow, displayId: number): void {
  if (exclusiveBoundsEventGuard?.window === w && exclusiveBoundsEventGuard.displayId === displayId) return
  stopExclusiveBoundsEventGuard()
  const stop = observeExclusiveBounds(w, {
    expected: () => {
      const display =
        screen.getAllDisplays().find((candidate) => candidate.id === displayId) ?? screen.getPrimaryDisplay()
      const stage = exclusiveOnboardingBounds(display.bounds, display.workArea, process.platform)
      // Linux: a frame already inside the work area is settled. Forcing the exact inset only
      // feeds the compositor's 1px growth and walks the bottom off the screen.
      if (process.platform !== 'linux') return stage
      try {
        const actual = w.getBounds()
        if (onboardingNativeBoundsCover(actual, stage, display.workArea, 'linux')) return actual
        return clampOnboardingToWorkArea(actual, display.workArea)
      } catch {
        return stage
      }
    },
    ownsDisplay: () => onboardingExclusiveLive() && !overlayWindowTransparent && win === w && !w.isMinimized()
  })
  exclusiveBoundsEventGuard = { window: w, displayId, stop }
}

/** A replay only retires its transparent predecessor after the opaque successor already covers its display. */
function coversExclusiveOnboardingDisplay(w: BrowserWindow, expectedDisplay?: Electron.Display): boolean {
  try {
    if (w.isDestroyed() || !w.isVisible()) return false
    const bounds = w.getBounds()
    const display = expectedDisplay ?? screen.getDisplayMatching(bounds)
    const stage = exclusiveOnboardingBounds(display.bounds, display.workArea, process.platform)
    return onboardingNativeBoundsCover(bounds, stage, display.workArea, process.platform)
  } catch {
    return false
  }
}

/** Reapply the stage when Electron has clamped the first onboarding setBounds. */
function reconcileExclusiveOnboardingBounds(w: BrowserWindow, display: Electron.Display): void {
  const stage = exclusiveOnboardingBounds(display.bounds, display.workArea, process.platform)
  try {
    const actual = w.getBounds()
    if (onboardingNativeBoundsCover(actual, stage, display.workArea, process.platform)) return
    // Linux: shorten a frame taller than the work area. Another exact setBounds is what the
    // compositor refuses (it parks y at the panel and keeps the fullscreen height).
    const next = process.platform === 'linux' ? clampOnboardingToWorkArea(actual, display.workArea) : stage
    w.setBounds(next, false)
    if (process.platform === 'linux') return
    const after = w.getBounds()
    if (!onboardingNativeBoundsCover(after, stage, display.workArea, process.platform)) {
      w.setBounds(stage, false)
      w.setPosition(stage.x, stage.y, false)
    }
  } catch {
    /* headless / already destroyed */
  }
}

/** Keep the opaque onboarding window on its stage only while it owns the display. */
function armExclusiveBoundsWatch(w: BrowserWindow, displayId: number): void {
  stopExclusiveBoundsWatch()
  const expiresAt = Date.now() + EXCLUSIVE_BOUNDS_WATCH_DURATION_MS
  let reconciliations = 0
  exclusiveBoundsWatchTimer = setInterval(() => {
    if (!onboardingExclusiveLive() || w.isDestroyed() || win !== w) {
      stopExclusiveBoundsWatch()
      return
    }
    if (w.isMinimized()) return // a minimized tour is the person's choice, not a clamp to repair
    const display =
      screen.getAllDisplays().find((candidate) => candidate.id === displayId) ?? screen.getPrimaryDisplay()
    const stage = exclusiveOnboardingBounds(display.bounds, display.workArea, process.platform)
    try {
      if (onboardingNativeBoundsCover(w.getBounds(), stage, display.workArea, process.platform)) {
        if (Date.now() >= expiresAt) stopExclusiveBoundsWatch()
        return
      }
      if (reconciliations >= EXCLUSIVE_BOUNDS_MAX_RECONCILIATIONS || Date.now() >= expiresAt) {
        mainLog.warn('[onboarding-bounds] native display reconciliation did not settle; stopped after bounded retries')
        stopExclusiveBoundsWatch()
        return
      }
      reconciliations += 1
      reconcileExclusiveOnboardingBounds(w, display)
    } catch {
      stopExclusiveBoundsWatch()
    }
  }, EXCLUSIVE_BOUNDS_WATCH_INTERVAL_MS)
  exclusiveBoundsWatchTimer.unref?.()
}

/** Returns false when a transparent overlay must be replaced before onboarding can be shown. */
function applyExclusiveOnboardingStage(w: BrowserWindow, display = screen.getDisplayMatching(w.getBounds())): boolean {
  // Totos-Mac 044c0f1: simple-fullscreen on a transparent window is a 3600×2338 RGBA(0,0,0,0) void.
  if (overlayWindowTransparent) {
    // Settings replay can re-enter through an auto-resize before the one-way onboarding IPC arrives.
    // Use the cover-then-retire handoff here too; generic destroy-then-create would briefly expose desktop.
    if (w === win) replaceTransparentOverlayWithExclusiveOnboarding()
    return false
  }
  stopOverlayCursorWatch()
  const stage = exclusiveOnboardingBounds(display.bounds, display.workArea, process.platform)
  currentWidth = stage.width
  lastBarHeight = stage.height
  applyOverlayChrome({ type: 'exclusive-onboarding' })
  try {
    w.setIgnoreMouseEvents(false)
  } catch {
    /* headless */
  }
  try {
    w.setMovable(false)
  } catch {
    /* headless */
  }
  try {
    w.setFullScreenable?.(true)
    w.setBackgroundColor(EXCLUSIVE_ONBOARDING_BACKGROUND)
    w.setOpacity(1)
  } catch {
    /* headless / already destroyed */
  }
  reconcileExclusiveOnboardingBounds(w, display)
  armExclusiveBoundsWatch(w, display.id)
  ensureExclusiveBoundsEventGuard(w, display.id)
  // FITO-185-S: never OS simpleFullScreen/kiosk on Electron 43+ (Tony FAIL e404460). Product path is
  // opaque bounds + show after Act1 first paint (FITO-185-Y). ASKTOTO_ALLOW_SFS only on Electron <=39.
  const mayOsExclusive =
    exclusiveMayUseSimpleFullScreen(overlayWindowTransparent) &&
    exclusiveOsFullscreenAllowed({
      electronVersion: process.versions.electron,
      allowSfsEnv: process.env.ASKTOTO_ALLOW_SFS,
      shotEnv: devEnv('ASKTOTO_SHOT')
    })
  try {
    if (mayOsExclusive && process.platform === 'darwin' && typeof w.setSimpleFullScreen === 'function') {
      if (!w.isSimpleFullScreen()) w.setSimpleFullScreen(true)
    } else if (mayOsExclusive && process.platform === 'win32' && typeof w.setKiosk === 'function') {
      if (!w.isKiosk()) w.setKiosk(true)
    }
  } catch {
    /* CI / Linux kiosk unsupported — bounds still cover the display */
  }
  return true
}

/** After onboardingDone only: leave exclusive fullscreen and park hide/island peek (never 880×816). */
function exitExclusiveOnboardingStage(): void {
  stopExclusiveBoundsWatch()
  stopExclusiveBoundsEventGuard()
  if (!win || win.isDestroyed()) return
  lockOnboardingAudioInRenderer(win)
  leaveExclusiveOsFullscreen(win)
  if (!overlayWindowTransparent) {
    recreateOverlayWindow()
    return
  }
  try {
    win.setFullScreenable?.(false)
    win.setMovable(true)
    win.setBackgroundColor(OVERLAY_TRANSPARENT_BACKGROUND)
  } catch {
    /* ignore */
  }
  applyOverlayAlwaysOnTop(win)
  applyOverlayChrome({ type: 'clear-minimized' })
  lastBarHeight = BAR_HEIGHT
  const display = screen.getDisplayMatching(win.getBounds())
  const layout = liveOverlayLayout()
  // The right edge rests through the geometry authority; every other placement takes the onboarding park.
  const park =
    resolvedOverlayPlacementForDisplay(display) === 'right-edge'
      ? rightEdgeBounds('rest', display, layout)
      : parkAfterExclusiveOnboarding(
          parkLayoutForDisplay(layout, display),
          getDisplayMetrics(display),
          ISLAND_TOP_MARGIN,
          liveOverlayPlacement()
        )
  currentWidth = park.width
  applyOverlayChrome({ type: 'set-resting', islandResting: overlayUsesHover(layout) })
  commitParkedOverlayBounds(park)
  startOverlayCursorWatch()
  applyHideClickThrough()
  applyOverlaySurfaceChrome()
}

/** Cancel only the fallback owned by this exact onboarding window. */
function clearCompletedOnboardingExitFallback(overlay?: BrowserWindow): void {
  const fallback = completedOnboardingExitFallback
  if (!fallback || (overlay && fallback.overlay !== overlay)) return
  clearTimeout(fallback.timer)
  completedOnboardingExitFallback = null
}

/**
 * `settings:set` replies before the renderer can send onboarding:exit. If that renderer wedges after
 * its durable save, finish the already-authorized opaque-to-transparent handoff from main instead of
 * leaving a completed setup screen frozen forever. Never run this recovery around live audio or STT.
 */
function armCompletedOnboardingExitFallback(overlay: BrowserWindow): void {
  clearCompletedOnboardingExitFallback()
  let fallback!: { overlay: BrowserWindow; timer: ReturnType<typeof setTimeout> }
  const timer = setTimeout(() => {
    if (completedOnboardingExitFallback !== fallback) return
    completedOnboardingExitFallback = null
    const listeningActive = isMeetingListening()
    const audioArmed = speechCaptureGrants.isArmed()
    if (
      !shouldRecoverCompletedOnboardingExit({
        sameOverlay: win === overlay,
        overlayDestroyed: overlay.isDestroyed(),
        onboardingLive: onboardingExclusiveLive(),
        overlayTransparent: overlayWindowTransparent,
        listeningActive,
        audioArmed,
        cloudSttActive: cloudSttIpcOwner !== null
      })
    )
      return
    postOnboardingDestination = 'answer'
    mainLog.warn('[onboarding] renderer missed completion handoff; recovering completed setup')
    auditLog('app.recovery', { kind: 'onboarding-completion-handoff' })
    exitExclusiveOnboardingStage()
  }, ONBOARDING_EXIT_FALLBACK_MS)
  fallback = { overlay, timer }
  completedOnboardingExitFallback = fallback
  timer.unref?.()
}

/** Windows and Linux: an ordinary app window unless Settings keeps it on top; macOS: overlay chrome. */
function currentOverlayAppWindow(transparent = overlayWindowTransparent): ReturnType<typeof overlayAppWindow> {
  const keepOnTop = getSettings().keepOnTop === true
  return overlayAppWindow({ platform: process.platform, onboardingLive: onboardingExclusiveLive(), transparent, keepOnTop })
}

function applyOverlayAlwaysOnTop(w: BrowserWindow): void {
  const pinned = currentOverlayAppWindow().pinnedOnTop
  try {
    if (pinned) w.setAlwaysOnTop(true, 'screen-saver')
    else w.setAlwaysOnTop(false)
    // Linux can turn the pin off again. Leaving the window on every workspace would keep it stuck there.
    if (process.platform === 'linux') w.setVisibleOnAllWorkspaces(pinned, { visibleOnFullScreen: pinned })
    else if (pinned) pinWindowOnAllWorkspaces(w)
  } catch {
    /* headless / already destroyed */
  }
}

function createWindow(targetDisplay?: Electron.Display): void {
  // Idempotent: `second-instance` is registered before app-ready and can call ensureWindow() while boot's
  // own runStep('createWindow') is still queued behind its awaits. Without this, the boot step would
  // overwrite `win` with a second BrowserWindow and orphan the first one — still visible, still
  // always-on-top, unreferenced.
  if (win && !win.isDestroyed()) return
  if (quitTrace.quitRequested) quitTrace.mark('WINDOW_CREATE_DURING_QUIT')
  if (!emittedAppStarted) {
    observability = startRunObservability({
      userData: app.getPath('userData'),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE,
      audit: auditLog,
      powerMonitor,
      stallWatchCommand: macStallWatchCommand(),
      deferStallSamplerStart: (start) => {
        bootWorkGate ? bootWorkGate.run('startStallSampler', start) : setImmediate(start)
      },
      deps: {
        scheduleFlush: (flush) => {
          bootWorkGate ? bootWorkGate.run('flushBootStages', flush) : setImmediate(flush)
        }
      }
    })
    settlePriorExit(observability.priorShutdown)
    emittedAppStarted = true
  }
  // Crash/recovery guard: render-process-gone recovery and the boot-retry path both rebuild the window, but
  // the pill flag and currentWidth survive the crash. A mini-pill (currentWidth === PILL_WIDTH) at the moment
  // it died would make the new window's mount effect call setWindowMode() -> setBounds({ width: currentWidth }),
  // squeezing the recovered Bar to the 220px pill width, and resizable:false blocks any manual fix. Reset both.
  applyOverlayChrome({ type: 'clear-minimized' })
  currentWidth = BAR_WIDTH
  // Wiped-profile onboarding owns the display (exclusiveOnboardingBounds) — never the 880×816 card
  // that overlapped Tony's work. Auto-resize must not shrink this until onboardingDone; exit then
  // parks hide/island at bounds.y (notch strip) so the hardware island can hit. getSettings() is file-keystore-safe here.
  const placementDisplay = targetDisplay ?? displayTarget.current()
  const onboardingLive = onboardingExclusiveLive()
  const layout = liveOverlayLayout()
  const placement = resolvedOverlayPlacementForDisplay(placementDisplay)
  const placementMetrics = getDisplayMetrics(placementDisplay)
  const firstPaint = clampToDisplayBounds(firstPaintOverlayBounds({
    onboardingDone: !onboardingLive,
    bounds: placementDisplay.bounds,
    workArea: placementDisplay.workArea,
    layout: parkLayoutForDisplay(layout, placementDisplay),
    metrics: placementMetrics,
    topMargin: ISLAND_TOP_MARGIN,
    placement,
    anchor: placement === 'right-edge' ? rightEdgeAnchors.fraction(placementDisplay) : undefined,
    platform: process.platform // Windows first run: a centred window that leaves the taskbar visible
  }), placementDisplay)
  if (onboardingLive) {
    currentWidth = firstPaint.width
    lastBarHeight = firstPaint.height
    applyOverlayChrome({ type: 'set-resting', islandResting: false })
  } else {
    currentWidth = firstPaint.width
    lastBarHeight = BAR_HEIGHT
    applyOverlayChrome({ type: 'set-resting', islandResting: overlayUsesHover(layout) })
  }
  const chrome = overlayWindowChrome(onboardingLive)
  const tourChrome = currentOverlayAppWindow(chrome.transparent)
  overlayWindowTransparent = chrome.transparent
  const deferFirstShow = isBootFirstShowDeferred()
  const constructStartedMs = performance.now()
  win = new BrowserWindow({
    title: 'Métis', // Electron otherwise titles the window with the package name until the renderer's <title> loads
    width: firstPaint.width,
    height: firstPaint.height,
    x: firstPaint.x,
    y: firstPaint.y,
    frame: false,
    transparent: chrome.transparent,
    hasShadow: false, // panel paints its own shadow; window shadow would box the transparent area
    resizable: false,
    movable: !onboardingLive,
    skipTaskbar: tourChrome.skipTaskbar,
    fullscreenable: chrome.fullscreenable,
    maximizable: false,
    minimizable: tourChrome.minimizable,
    roundedCorners: chrome.roundedCorners,
    // macOS default min height can be ~44. Hide park is 8×2; without this, a display
    // move reports 8×44 (Tony listwins) even after clampHeight lets 2px through.
    minWidth: 1,
    minHeight: 1,
    // Hide park is at bounds.y (0 on primary). Without this, darwin clamps
    // setBounds into workArea.y≈39 — the visible purple 8×2 hairline.
    enableLargerThanScreen: true,
    // FITO-185-Z: exclusive MUST show immediately with the no-JS Act1 shell in index.html.
    // 185-Y hid exclusive until paint (ctor show gated off while onboarding live) and left
    // the window off-screen ~5s (WINDOW_AT≈5s) — Ultron stamp bar FAIL: Act1 ≤300ms from
    // PROCESS START. Shell (CSS poster + Métis + Next) is in first HTML parse; never wait.
    show: !deferFirstShow, // M2-0031: the boot window is built hidden and shown next task, never gated on 'ready-to-show'
    paintWhenInitiallyHidden: false, // M2-0031: its first frame is painted in the show task, not the constructor's
    backgroundColor: chrome.backgroundColor,
    acceptFirstMouse: true, // macOS: first click activates + hits the target without needing a second click
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: DEVTOOLS_ENABLED,
      backgroundThrottling: false,
      webSecurity: true,
      ...BOOT_WINDOW_OPTIONS.webPreferences
    },
    ...BOOT_WINDOW_OPTIONS.window // M2-0516: a QA-identity-only variant's values; none in every shipping build
  })
  observeQuitWindow(win, quitTrace)
  observability?.recordBootStage('createWindow.construct', performance.now() - constructStartedMs, {
    transparent: chrome.transparent,
    windowVariant: BOOT_WINDOW_VARIANT
  })
  const prewarmMs = takeBootWindowPrewarmMs() // M2-0519: the boot prewarm ran before observability started; recorded once
  if (prewarmMs !== null)
    observability?.recordBootStage('createWindow.prewarm', prewarmMs, {
      transparent: chrome.transparent,
      windowVariant: BOOT_WINDOW_VARIANT
    })
  ensureMetisCommandRuntime({
    getSettings,
    commandControl,
    getCommandOwner: () => (win && !win.isDestroyed() ? { webContentsId: win.webContents.id } : null)
  })

  try {
    // Frameless transparent windows on darwin still inherit an OS min (~44). Hide park is 8×2.
    try {
      win.setMinimumSize(1, 1)
    } catch {
      /* headless */
    }
    if (onboardingLive) applyExclusiveOnboardingStage(win, placementDisplay)
    applyOverlayAlwaysOnTop(win)
    overlayReconciler.bindWindow(win)
    // FITO-185-Z: show exclusive NOW (ctor show:true + activating show). The no-JS Act1
    // shell (poster CSS + Métis + Next) is in index.html — never hide-for-seconds.
    // FITO-185-T: activating show (not showInactive) so Act 1 is not behind Finder.
    // M2-0031: a boot window built hidden takes this same show in the next task (scheduleCurrentFirstShow below).
    if (onboardingLive && !deferFirstShow) {
      try {
        showForExclusiveOnboarding(win)
      } catch {
        /* headless */
      }
    }
    // Apply the same capture-protection decision during onboarding and normal overlay use.
    win.setContentProtection(contentProtectionOn())
    // Island/bar overlay stays out of Mission Control; exclusive Act 1 must remain findable.
    win.setHiddenInMissionControl?.(!onboardingLive)
    // Windows re-evaluates skipTaskbar on show. Linux uses the same ordinary window, so keep its taskbar button too.
    if (process.platform === 'win32' || process.platform === 'linux') {
      const overlay = win // capture THIS instance — the module-level `win` binding is reassignable
      const reassertSkipTaskbar = (): void => overlay.setSkipTaskbar(currentOverlayAppWindow().skipTaskbar)
      overlay.on('restore', () => islandResting() && overlay === win && reveal('activate', { focus: true }))
      overlay.on('show', reassertSkipTaskbar)
      overlay.on('restore', reassertSkipTaskbar)
      overlay.on('focus', reassertSkipTaskbar)
    }
  } catch (e) {
    // A throw here (rare GPU/compositor-specific native call failure) previously left `win` pointing at a
    // half-configured, never-loaded BrowserWindow that ensureWindow() would treat as healthy forever — it
    // only checks `win && !win.isDestroyed()`, with no load-state check. Destroy the partial window and
    // null the module ref before rethrowing so the caller (the boot runStep's catch, or ensureWindow's own
    // try/catch on recovery) can cleanly recreate on its next attempt instead of reusing a broken window.
    mainLog.error('[createWindow] post-construction setup failed, discarding partial window:', e)
    stopExclusiveBoundsEventGuard()
    try {
      win?.destroy()
    } catch {
      /* already gone */
    }
    win = null
    throw e
  }

  // Capture THIS window instance so a late 'closed' from a crashed/replaced window can't null out a
  // freshly-recreated one (render-process-gone recovery reassigns `win` before the old one's 'closed'
  // may fire). Only clear the module ref when it still points at the window that closed.
  const self = win
  // M2-0518 App Nap hold, plus the orbs' hidden signal (backgroundThrottling is off, so the page never reports hidden).
  bindOverlayShownState(self, powerSaveBlocker)
  // `closed` fires after Electron destroys WebContents. Capture the exact wrappers and owner ID while
  // live so cleanup never reads a destroyed getter or revokes a replacement renderer.
  const selfWebContents = self.webContents
  const selfOwner: CloudSttWindowOwner<BrowserWindow, Electron.WebContents> = {
    window: self,
    webContents: selfWebContents,
    webContentsId: selfWebContents.id
  }
  importJobsSnapshotIpc.trackMainDocument(
    selfWebContents,
    () => win === self,
    () => invalidateCloudSttOwner(selfOwner)
  )
  win.on('blur', () => commandControl.onWindowBlurred(win === self, parkRightEdgeReaderOnBlur))
  win.on('hide', () => {
    if (win === self) {
      hardStopInputSession('window-hidden')
      revokePendingMeetingMicCaptureGrants('window-hidden')
    }
    commandControl.onWindowHidden(win === self)
  })
  const revalidateInputSessionAfterShow = (): void => {
    // A renderer must fetch a fresh context after becoming visible; no pre-hide lease can be revived.
    if (win === self) {
      hardStopInputSession('cancelled')
      revokePendingMeetingMicCaptureGrants('cancelled')
    }
  }
  win.on('show', revalidateInputSessionAfterShow)
  win.on('restore', revalidateInputSessionAfterShow)
  win.on('closed', () =>
    observeClosedCleanup(quitTrace, () => {
      clearCompletedOnboardingExitFallback(self)
      // Import jobs belong to main plus the hidden decoder window, so closing the overlay never abandons
      // a selected recording. Their checkpointed state resumes even if the entire app exits. A retiring
      // window can close after an opaque replacement has already become `win`; it must not cancel work
      // owned by that replacement.
      if (win !== self) return
      // Window destruction ends the meeting renderer owner. Ordinary hide preserves it.
      hardStopMeetingCapture('owner-replaced')
      hardStopInputSession('window-hidden')
      commandControl.revokeForLifecycleEvent('window_closed')
      // Abort any in-flight LLM streams so their callbacks don't fire against a destroyed window.
      abortAllAskStreams(streams)
      invalidateCloudSttOwner(selfOwner)
      stopOverlayCursorWatch()
      stopExclusiveBoundsWatch()
      stopExclusiveBoundsEventGuard()
      win = null
    })
  )

  // Security: never let model-output links navigate the trusted renderer or open child windows
  // that inherit the privileged preload. External https links open in the real browser instead.
  installLinkPolicy(win.webContents)
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (win === self && isMainFrame && !isInPlace) hardStopInputSession('owner-replaced')
    if (win === self && isMainFrame && !isInPlace)
      resetOverlayAir(() => (overlayPointerOverAir = false), applyHideClickThrough)
  })
  bindRendererResets(win.webContents, meetingMicCaptureAuthority)
  voiceActions?.bindWebContents(win.webContents)
  // Debug aid (opt-in via ASKTOTO_DEBUG_RENDERER): mirror renderer console warnings/errors into the
  // main-process log so a crash-to-error-boundary can be diagnosed without opening the renderer devtools.
  if (process.env.ASKTOTO_DEBUG_RENDERER) {
    win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      // console.* is a no-op in a packaged GUI build with no console — route to the real sink so this
      // debug mirror actually produces diagnosable output.
      if (level >= 2) mainLog.info(`[renderer] ${message}  (${sourceId}:${line})`)
    })
  }
  // A renderer that is wedged (event loop stuck) never fires render-process-gone below, so the island can
  // sit blank with no trace in any log. Record it, and record the recovery. No automatic reload: Chromium
  // recovers most stalls on its own, and a forced reload mid-meeting would drop the live transcript.
  // M2-0006: when the overlay recovers on its own, pair it with how long it was wedged — 'app.unresponsive'
  // alone cannot tell a stall Chromium recovered from a wedge that never did.
  const responsiveness = createResponsivenessTracker()
  orbDrag.endOnRendererLoss(win.webContents, () => win === self) // a dead or wedged renderer cannot send its drag end
  win.on('unresponsive', () => {
    if (win !== self) return
    responsiveness.markUnresponsive()
    mainLog.warn('[renderer-unresponsive] overlay renderer stopped responding')
    auditLog('app.unresponsive', { kind: 'overlay' })
  })
  win.on('responsive', () => {
    if (win !== self) return
    mainLog.info('[renderer-responsive] overlay renderer recovered')
    const stallMs = responsiveness.markResponsive()
    if (stallMs !== null) auditLog('app.responsive', { kind: 'overlay', stallMs })
  })
  // M2-0037 (B3-RC2): bounds the render-process-gone reload below to 3 reloads/60s instead of reloading
  // forever. did-finish-load is the "this reload actually worked" signal the budget resets on once the
  // content stays up for its own alive window — see lifecycle/reload-budget.ts.
  const reloadBudget = createReloadBudget()
  self.webContents.on('did-finish-load', () => {
    if (win !== self) return
    reloadBudget.onDidFinishLoad()
  })
  // The BrowserWindow survives a renderer crash (GPU/compositor crash, OOM in the in-renderer ASR
  // worker) — only its content dies, so `win` stays non-null while hotkeys/tray silently no-op into the
  // dead renderer and the overlay sits permanently blank. Previously this was only logged via
  // console.log gated behind ASKTOTO_DEBUG_RENDERER (never in a packaged build, never persisted).
  // Persist it like onFatal does for a main-process crash, then reload the same content so the overlay
  // recovers instead of hanging forever.
  win.webContents.on('render-process-gone', (_e, details) => {
    if (win !== self) return
    hardStopInputSession('cancelled')
    hardStopMeetingCapture('owner-replaced', 'discard')
    commandControl.revokeForLifecycleEvent('renderer_replaced')
    mainLog.error(`[renderer-gone] reason=${details.reason} exitCode=${details.exitCode}`)
    auditLog('app.crash', crashDetail('render-process-gone', { reason: details.reason, exitCode: details.exitCode }))
    // The content died instead of recovering on its own — any pending unresponsiveSince belongs to a wedge
    // that will never get its matching 'responsive'. Without this, a later 'unresponsive' in the reloaded
    // renderer would be paired with the stale one and report a stallMs of however long it's been since.
    responsiveness.markGone()
    // A dead/reloading renderer cannot receive final STT messages or issue Stop. Force-close the live
    // socket before reload so provider callbacks cannot bleed into the new renderer session.
    invalidateCloudSttOwner(selfOwner)
    // MQA-038: the reloaded window never sends listeningState(false). Reset Dust, the tray, and power save here.
    resetDustConversation()
    discardActiveLiveSpeakerSession()
    setListeningActive(false)
    lastPlainAskAt = 0
    audioSelfTest = false
    setAudioArmed(false)
    setTrayRecording(false)
    setRecordingPowerSaveBlock(false)
    // MQA-196: the geometry half of the same root cause. If the overlay was collapsed to the mini-pill
    // when the renderer died, the remounted App boots `minimized` false and renders the full Bar, but its
    // mount-effect windowMode('bar') would setBounds({ width: currentWidth }) with the surviving pill
    // width — squeezing the recovered bar into a ~130px sliver that resizable:false makes unfixable. Same
    // two lines createWindow's crash guard uses, for the reload path that never reaches it.
    applyOverlayChrome({ type: 'renderer-gone' })
    currentWidth = BAR_WIDTH
    try { resetOverlayAir(() => (overlayPointerOverAir = false), applyHideClickThrough) } catch { /* still reload */ }
    if (onboardingExclusiveLive() && !self.isDestroyed()) {
      const retainedOwnership = applyExclusiveOnboardingStage(self)
      // A transparent renderer can crash after Settings durably re-arms onboarding but before its
      // replay IPC runs. The exclusive helper then creates the opaque successor itself; this retiring
      // crash callback must not show, resize, or reload that successor.
      if (!retainedOwnership && win !== self) return
      if (retainedOwnership) {
        try {
          showForExclusiveOnboarding(self)
        } catch {
          /* headless */
        }
      }
    }
    if (win !== self || self.isDestroyed()) return
    // M2-0037 (B3-RC2): consumed only once we know this crash will actually be handled — computing it
    // any earlier would count a reload against the budget for an event one of the guards above discards.
    const reloadDecision = reloadBudget.onRenderProcessGone(details.reason)
    // 'ignore' (clean-exit): the content exited on purpose, not a crash — never reload for it.
    if (reloadDecision === 'ignore') return
    if (reloadDecision === 'halt') {
      auditLog('app.render_loop_halted', { reason: details.reason, exitCode: details.exitCode })
      void showRenderLoopHaltedDialog(
        details.reason,
        details.exitCode,
        () => win !== self || self.isDestroyed(),
        (opts) => dialog.showMessageBox(self, opts),
        {
          reload: () => reloadOverlay(self),
          quit: () => app.quit(),
          // Mirrors the openPath IPC handler's requireAuth() gate for the same
          // shell.openPath(resolveMeetingsFolder(...)) call, so a locked session gets no button rather
          // than one whose click silently does nothing.
          openMeetingsFolder: requireAuth()
            ? async () => {
                const folder = resolveMeetingsFolder(getSettings())
                const unanswered = 'This could not be opened on this computer.'
                const openError =
                  typeof setTimeout === 'function'
                    ? await new Promise<string>((resolve) => {
                        let settled = false
                        const finish = (value: string): void => {
                          if (settled) return
                          settled = true
                          clearTimeout(timer)
                          resolve(value)
                        }
                        const timer = setTimeout(() => finish(unanswered), 4_000)
                        void shell.openPath(folder).then(
                          (err) => finish(err || ''),
                          () => finish(unanswered)
                        )
                      })
                    : await shell.openPath(folder).then(
                        (err) => err || '',
                        () => unanswered
                      )
                if (openError) mainLog.warn('[render-loop-halted] open meetings folder failed:', openError)
              }
            : undefined,
          copyDiagnostics: () =>
            clipboard.writeText(
              formatRenderLoopDiagnostics({
                version: app.getVersion(),
                platform: process.platform,
                arch: process.arch,
                packaged: app.isPackaged,
                reason: details.reason,
                exitCode: details.exitCode,
                at: new Date().toISOString()
              })
            )
        }
      ).catch((err) => mainLog.warn('[render-loop-halted] dialog failed:', err))
      return
    }
    reloadOverlay(self)
  })
  // FITO-185-N: stamp exclusiveOnboarding on BOTH packaged file:// and dev ELECTRON_RENDERER_URL.
  // The same helper is used by crash recovery, so the parser-time Act 1 shell cannot disappear there.
  const rendererUrl = overlayRendererUrl()
  // The one-time onboarding destination belongs to this replacement only. Later renderer recovery
  // should preserve the user's current surface rather than repeatedly forcing Settings.
  postOnboardingDestination = 'answer'
  // M2-0516: boot's window navigates in its own task, after the constructor's and before its first show's; every
  // other caller navigates here (lifecycle/first-show.ts). `win` inside is the window being navigated.
  navigateWindow(
    deferFirstShow,
    win,
    () => win,
    (win) =>
      timeBootStage(observability, 'createWindow.navigate', () => {
        // Bounded launch evidence only. Normal onboarding never serializes renderer state to disk.
        if (process.env.ASKTOTO_MAC_LAUNCH_GATE === '1') {
          bindAct1DomProbe(win.webContents, {
            expectedUrl: rendererUrl,
            outPath: join(app.getPath('userData'), 'logs', 'act1-dom.json'),
            audit: (summary) => auditLog('app.act1.dom', summary)
          })
        }
        // MQA-318 / M2-0006: unconditional — never gated on ASKTOTO_MAC_LAUNCH_GATE, unlike bindAct1DomProbe
        // above. A session with app.started but no renderer.ready must always be visible in the audit log.
        bindReadinessThenNavigate(win, rendererUrl, () => {
          auditLog('app.renderer.ready', { version: app.getVersion(), platform: process.platform, arch: process.arch })
        })
      }),
    (e) => mainLog.error('[createWindow] boot navigation failed:', e)
  )
  // Both keep the ctor show:true activation (focus + front): exclusive via FITO-185-T, the overlay via show().
  if (deferFirstShow)
    scheduleCurrentFirstShow(
      win,
      () => win,
      (firstShown) =>
        timeBootStage(observability, 'createWindow.firstShow', () =>
          onboardingLive ? showForExclusiveOnboarding(firstShown) : firstShown.isVisible() || firstShown.show()
        ),
      containOnOneDisplay // F11: the last setBounds of the first run, before the show
    )
  const overlay = win
  let exclusiveRevealed = false
  const revealExclusiveWhenPainted = (): void => {
    if (win !== overlay || overlay.isDestroyed()) return
    if (!onboardingExclusiveLive()) return
    if (exclusiveRevealed) return
    exclusiveRevealed = true
    // FITO-185-T: Electron 43+ never SFS (185-S). showInactive left Act 1 behind Finder while
    // Goldberg played (Tony FAIL cf2f67d). Re-assert activating show from FITO-185-P.
    try {
      showForExclusiveOnboarding(overlay)
    } catch {
      /* headless */
    }
  }
  // FITO-185-Z: reassert activating show on ready-to-show / dom-ready / did-finish-load.
  // Do NOT gate on poster decode or act1-first-paint — that was 185-Y's ~5s hide FAIL.
  // Shell chrome (Métis + Next) is enough; poster CSS paints with first HTML frame.
  const ACT1_SHELL_READY = `(() => {
    try {
      if (document.documentElement.classList.contains('act1-first-paint')) return true
      const chrome = document.getElementById('act1-boot-chrome')
      const next = document.getElementById('act1-boot-next') || document.querySelector('button.onboard-cta')
      const word = document.getElementById('act1-boot-wordmark') || document.querySelector('.hero-wordmark')
      return !!(chrome || next || word)
    } catch {
      return false
    }
  })()`
  const pollAct1Paint = (): void => {
    if (exclusiveRevealed || win !== overlay || overlay.isDestroyed()) return
    // Always reassert show for exclusive — never wait on img.complete.
    revealExclusiveWhenPainted()
    void overlay.webContents.executeJavaScript(ACT1_SHELL_READY, true).catch(() => {
      /* about:blank / destroyed */
    })
  }
  overlay.webContents.on('dom-ready', () => {
    pollAct1Paint()
  })
  overlay.once('ready-to-show', pollAct1Paint) // never fires under paintWhenInitiallyHidden:false; the other triggers reveal Act1
  overlay.webContents.once('did-finish-load', pollAct1Paint)
  // FITO-185-G-SHOW: hard reassert at 2s (already shown; belt-and-suspenders).
  if (onboardingLive) {
    const revealTimer = setTimeout(() => {
      try {
        revealExclusiveWhenPainted()
      } catch {
        /* headless */
      }
    }, 2000)
    revealTimer.unref?.()
  }
  startOverlayCursorWatch()
  applyHideClickThrough()
  applyOverlaySurfaceChrome()
}

function resizeTopFor(display: Electron.Display, layout: OverlayLayout, resting: boolean, height: number): number {
  const metrics = getDisplayMetrics(display)
  const margins = { topMargin: ISLAND_TOP_MARGIN, edgeMargin: RESIZE_EDGE_MARGIN }
  return resizeTopY({ layout, islandResting: resting, anchorY: userAnchor.on(display.id), height, metrics, ...margins })
}

function resizeTo(height: number): void {
  if (!win) return
  // Exclusive onboarding owns the display. Auto-resize must not shrink to the 880×816 card.
  if (onboardingExclusiveLive()) {
    applyExclusiveOnboardingStage(win)
    return
  }
  // MQA-286 — Settings hug reports ~325px. Never keep park / bar height while Settings is open.
  // Circle rest must not take this branch: settingsSurfaceOpen leftover + isMinimized was the
  // 880×1017 gray Settings sheet under the Ask bar.
  if (settingsSurfaceOpen() && !isMinimized()) {
    const display = screen.getDisplayMatching(win.getBounds())
    const open = settingsOpenRect(getDisplayMetrics(display), ISLAND_TOP_MARGIN)
    const rect = fitSettingsSurface(open, display.workArea.height, BAR_MIN_HEIGHT, settingsContentHeight(height))
    currentWidth = SETTINGS_WINDOW_MIN.width
    const b = win.getBounds()
    if (b.width === rect.width && b.height === rect.height && b.y === rect.y) return
    win.setBounds(rect, false)
    return
  }
  const display = screen.getDisplayMatching(win.getBounds())
  const layout = liveOverlayLayout()
  const placement = resolvedOverlayPlacementForDisplay(display)
  if (placement === 'right-edge') return
  const rest = overlayRestSize(layout, getDisplayMetrics(display))
  // Hide rest is a 1–8px hairline. BAR_MIN_HEIGHT (44) must never grow it into Tony's slab.
  if (!settingsSurfaceOpen() && islandResting() && layout === 'hide') return
  if (!settingsSurfaceOpen() && shouldIgnoreResizeWhilePeekResting(islandResting(), height, rest.height)) return
  // Clamp + reposition against the display the OVERLAY is actually on (not the cursor's). Otherwise, on a
  // laptop + external monitor of different heights, a streaming answer clamps to the wrong monitor and the
  // window jumps vertically while the cursor sits on the other screen.
  const { workArea } = display
  // OverlayPeek can still report 2–20px after restoreBarWidth. clampHeight would floor that
  // to BAR_MIN_HEIGHT 44 (880×44 Show Métis). Revealed Hide/Island stays the Ask bar.
  const circleRest = circleRestAt(isMinimized(), layout, getSettings().overlayOrbStyle, currentWidth)
  const lifted = overlayRevealedContentHeight({
    islandResting: islandResting(),
    minimized: isMinimized(),
    settingsOpen: settingsSurfaceOpen(),
    reportedHeight: overlayRestReportedHeight(height, circleRest),
    minBarHeight: ASK_REVEAL_MIN_HEIGHT_PX,
    usesHover: overlayUsesHover(layout)
  })
  const h = clampHeight(Math.round(lifted), workArea.height)
  const b = win.getBounds()
  if (h === b.height && currentWidth === b.width) {
    // Only remember this height for restore-on-expand when it's the real bar, not the mini-pill's
    // much shorter content — see isMinimized comment above. Never store Settings 800+ (ghost slab).
    if (!isMinimized() && !islandResting()) lastBarHeight = rememberBarContentHeight(h, lastBarHeight)
    return // idempotent — skip a no-op setBounds (belt-and-braces with the renderer-side resize dedup)
  }
  if (!isMinimized() && !islandResting()) lastBarHeight = rememberBarContentHeight(h, lastBarHeight)
  // Resting hide/island stay at hoverRestTop (island hit). Revealed chrome sits at islandSafeTop
  // (below the notch). Do not fight macOS by writing y=0 on the full bar every tick. A dragged Bar keeps userAnchorY.
  const y = resizeTopFor(display, layout, islandResting(), h)
  // When the width changes (collapse to / expand from the mini-pill), recenter around the old midpoint
  // so the overlay stays put; otherwise keep the left edge. Clamp x into the work area either way.
  const x = recenterXForWidth(b.x, b.width, currentWidth, workArea, RESIZE_EDGE_MARGIN)
  win.setBounds({ x, y, width: currentWidth, height: h }, false)
  if (circleRest) orbDrag.resized()
}

/** Collapse to / expand from the control mini-pill by switching the window width; the renderer's
 *  auto-resize then settles the height to whichever surface is shown. */
function setMinimizedWidth(narrow: boolean): void {
  orbDrag.end() // a collapse/expand is a non-drag window change: it clears a lost drag end
  if (onboardingExclusiveLive()) return
  // Hide/Island: ignore collapse. Do not grow a pill and do not jump layout to Bar.
  if (narrow && !overlayAllowsMinimize(liveOverlayLayout())) return
  // Flip BEFORE resizeTo so the pill's own resize reports (while narrow) never clobber lastBarHeight,
  // and so expanding restores the last real bar height instead of the pill's tiny one.
  if (narrow) {
    if (settingsSurfaceOpen()) leaveSettingsSurface()
    applyOverlayChrome({ type: 'minimize' })
    applyHideClickThrough()
    // Circle rest is the 41 host. A Settings-tall lastBarHeight was the gray box under Jarvis.
    const circleRest = minimizedCircleRestBounds({
      layout: liveOverlayLayout(),
      style: parseOverlayOrbStyle(getSettings().overlayOrbStyle)
    })
    if (circleRest) {
      currentWidth = circleRest.width
      resizeTo(circleRest.height)
      return
    }
    currentWidth = PILL_WIDTH
    resizeTo(rememberBarContentHeight(lastBarHeight, BAR_IDLE_HEIGHT_PX))
    return
  }
  const leavingPill = isMinimized()
  applyOverlayChrome({ type: 'expand-pill' })
  // Leaving the pill on Hide/island with the pointer outside the island/bar must PARK the rest
  // (Tony live: 560×103 stub at Y=39). The pill itself is not the bar.
  if (
    shouldParkHoverRestAfterLeavingSurface({
      layout: liveOverlayLayout(),
      pointerInIslandOrBar: pointerInIslandOrBar({ ignoreWindow: leavingPill })
    })
  ) {
    overlayCursorWatchHovering = false
    parkOverlayAfterHideSpring()
    notifyOverlayCursorHover(false)
    return
  }
  currentWidth = BAR_WIDTH
  resizeTo(lastBarHeight)
}

/**
 * Switch the overlay between the compact 'bar' and the wide, fixed 'settings' surface.
 * Settings keeps the same top edge (so it grows downward from the bar) and centers horizontally,
 * clamped to the work area. Exiting restores the bar's width and last content height.
 */
// Top margin (px) for BAR chrome. Hide/island ignore this and park at bounds.y (hover rest).
const ISLAND_TOP_MARGIN = 8
// Top margin (px) for the ONE-TIME initial window placement in createWindow — deliberately larger than
// ISLAND_TOP_MARGIN so a freshly-launched window doesn't appear jammed against the very top edge before
// the user has ever triggered the auto-hide anchor.
const TOP_CENTER_MARGIN_PX = 24
// Edge margin (px) resizeTo keeps clear on every side while sliding/recentering a growing or narrowing
// bar — small breathing room from the raw screen edge, distinct from ISLAND_TOP_MARGIN (the auto-hide
// anchor's OWN resting position, which intentionally sits closer to y=0).
const RESIZE_EDGE_MARGIN = 8

function liveOverlayLayout(): OverlayLayout {
  return resolveOverlayPresentation({
    placement: liveOverlayPlacement(),
    layout: parseOverlayLayout(getSettings().overlayLayout)
  }).layout
}

/** Physical placement is separate from visual chrome. Older or malformed settings stay top-center. */
function liveOverlayPlacement(): OverlayPlacement {
  return parseOverlayPlacement(getSettings().overlayPlacement)
}

/** The sidecar falls back to the established top-center behavior on a constrained display. */
function resolvedOverlayPlacementForDisplay(display: Electron.Display): OverlayPlacement {
  return resolveOverlayPlacement(liveOverlayPlacement(), getDisplayMetrics(display))
}

/** Per-display right-edge anchor (right-edge-anchor.ts); every right-edge rect follows it. */
const rightEdgeAnchors = createRightEdgeAnchors({
  stored: () => ({
    anchors: getSettings().overlayRightEdgeAnchorByDisplay,
    legacy: getSettings().overlayRightEdgeYByDisplay
  }),
  saveAnchors: (anchors) =>
    setSettings({ overlayRightEdgeAnchorByDisplay: { ...getSettings().overlayRightEdgeAnchorByDisplay, ...anchors } }),
  lockedKeys: getLockedKeys,
  rightEdgeLive: () => liveOverlayPlacement() === 'right-edge',
  warn: (message, error) => mainLog.warn(`[overlay-placement] ${message}`, error),
  later: (run, ms) => setTimeout(run, ms).unref?.()
})

/** The one main-process bridge from live displays to pure placement geometry (right-edge: applyRightEdgeBounds). */
function overlayPositionForDisplay(
  width: number,
  height: number,
  layout: OverlayLayout,
  display: Electron.Display,
  topMargin: number
): { x: number; y: number } {
  return overlayPlacementPosition({
    placement: liveOverlayPlacement(),
    width,
    height,
    layout,
    metrics: getDisplayMetrics(display),
    topMargin
  })
}

/** Parked chrome on `display`: Hide shows the Island rail where a display continues past the right edge. */
function parkLayoutForDisplay(layout: OverlayLayout, display: Electron.Display): OverlayLayout {
  if (layout !== 'hide' || resolvedOverlayPlacementForDisplay(display) !== 'right-edge') return layout
  const others = screen
    .getAllDisplays()
    .filter((other) => other.id !== display.id)
    .map((other) => other.bounds)
  return rightEdgeParkLayout(layout, getDisplayMetrics(display), others, rightEdgeAnchors.fraction(display))
}

function parkedOverlayBounds(layout: OverlayLayout, display: Electron.Display): Electron.Rectangle {
  if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') return rightEdgeBounds('rest', display, layout)
  return parkAfterExclusiveOnboarding(
    parkLayoutForDisplay(layout, display),
    getDisplayMetrics(display),
    ISLAND_TOP_MARGIN,
    liveOverlayPlacement()
  )
}

function overlayHoverRestRect(layout: OverlayLayout, display: Electron.Display): Electron.Rectangle {
  const rightEdge = resolvedOverlayPlacementForDisplay(display) === 'right-edge'
  return hoverWatchRestRect(
    layout,
    getDisplayMetrics(display),
    liveOverlayPlacement(),
    rightEdge ? rightEdgeAnchors.fraction(display) : undefined
  )
}

/** Right-edge bounds at the display's anchor: open, the Reader while the page has it pending, otherwise the
 *  legacy drawer; at rest the Hide band or the Island tab. */
function rightEdgeBounds(
  surface: 'open' | 'rest',
  display: Electron.Display,
  layout: OverlayLayout = liveOverlayLayout()
): Electron.Rectangle {
  if (surface === 'open') return rightEdgeAnchors.rect(rightEdgeSession.readerPending() ? 'reader' : 'open', display)
  return rightEdgeAnchors.rect(parkLayoutForDisplay(layout, display) === 'hide' ? 'band' : 'tab', display)
}

/** The only writer of right-edge window bounds (M2-0202 D8c): every right-edge path sets bounds here, from
 *  rightEdgeBounds, so open, rest and band agree on one anchor. A rest the OS widened keeps its right edge. */
function applyRightEdgeBounds(
  surface: 'open' | 'rest',
  display: Electron.Display,
  layout: OverlayLayout = liveOverlayLayout()
): Electron.Rectangle {
  const rect = rightEdgeBounds(surface, display, layout)
  currentWidth = rect.width
  userAnchor.set(null) // the sidecar's y is not a top-center anchor
  if (!win || win.isDestroyed()) return rect
  if (surface === 'open') {
    const b = win.getBounds()
    if (b.x !== rect.x || b.y !== rect.y || b.width !== rect.width || b.height !== rect.height)
      win.setBounds(rect, false)
    return rect
  }
  win.setBounds(rect, false)
  try {
    const after = win.getBounds()
    const target = rightAnchoredParkPosition(rect, after.width)
    if (after.x !== target.x || after.y !== target.y) win.setPosition(target.x, target.y, false)
  } catch {
    /* headless */
  }
  return rect
}

/** Electron's Linux cursor stays at the first point it read. The display pointer is live; the Electron point is the fallback. */
function watchCursor(): { x: number; y: number } {
  linuxCursorPoke()
  return overlayCursorPoint(screen.getCursorScreenPoint(), linuxCursorLatest())
}

function overlayCursorWatchWanted(): boolean {
  if (onboardingExclusiveLive()) return false
  try {
    return shouldWatchOverlayCursor(process.platform, getSettings().onboardingDone, liveOverlayLayout())
  } catch {
    return false
  }
}

function stopOverlayCursorWatch(): void {
  if (overlayCursorWatchTimer) {
    clearTimeout(overlayCursorWatchTimer)
    overlayCursorWatchTimer = null
  }
  overlayCursorWatchHovering = false
  overlayCursorWatchHeldCursor = null
  overlayCursorWatchEnteredAt = null
  overlayCursorWatchLastPoint = null
  overlayCursorWatchLastGeometryAt = 0
  releaseSettingsMtimeLease()
  cancelOverlayLeavePark()
}

/** One cursor sample. A still pointer returns the next delay without getBounds or getSettings. */
function sampleOverlayCursorWatch(): number | null {
  if (!win || win.isDestroyed()) {
    stopOverlayCursorWatch()
    return null
  }
  let cursor: { x: number; y: number }
  try {
    cursor = watchCursor()
  } catch {
    return CURSOR_WATCH_INTERVAL_MS
  }
  const now = performance.now()
  const schedule = cursorWatchSchedule({
    cursor,
    previous: overlayCursorWatchLastPoint,
    now,
    lastGeometryAt: overlayCursorWatchLastGeometryAt,
    dwellArmed: overlayCursorWatchEnteredAt !== null
  })
  overlayCursorWatchLastPoint = cursor
  if (!schedule.geometry) return schedule.delayMs
  overlayCursorWatchLastGeometryAt = now
  // The geometry tick calls getSettings several times. One stat snapshot covers the burst.
  leaseSettingsMtimes(CURSOR_WATCH_SETTINGS_TTL_MS)
  try {
    tickOverlayCursorWatch()
  } catch {
    /* one bad sample must not retire the watch */
  }
  // tick stops the watch itself when hover is no longer wanted. Stop again if that raced.
  if (!win || win.isDestroyed() || !overlayCursorWatchWanted()) {
    stopOverlayCursorWatch()
    return null
  }
  return schedule.delayMs
}

function armOverlayCursorWatch(delayMs: number): void {
  overlayCursorWatchTimer = setTimeout(() => {
    overlayCursorWatchTimer = null
    const next = sampleOverlayCursorWatch()
    if (next !== null) armOverlayCursorWatch(next)
  }, delayMs)
  overlayCursorWatchTimer.unref?.()
}

function startOverlayCursorWatch(): void {
  stopOverlayCursorWatch()
  if (!overlayCursorWatchWanted() || !win || win.isDestroyed()) return
  armOverlayCursorWatch(CURSOR_WATCH_INTERVAL_MS)
}

function tickOverlayCursorWatch(): void {
  if (!win || win.isDestroyed() || !overlayCursorWatchWanted()) {
    stopOverlayCursorWatch()
    return
  }
  if (win.isMinimized()) return // a window the person minimized is not revealed by hovering the top edge
  // The Reader is a document the user opened (spec v3 §6): no leave-park, unhovered auto-park or dwell park
  // applies to it. It parks only on an explicit Hide, Escape, the hotkey, the tray or a window blur.
  if (!islandResting() && rightEdgeSession.readerPending()) {
    overlayCursorWatchEnteredAt = null
    return
  }
  // A parked Settings-tall ghost heals here. If the heal was refused because the
  // pointer is in the top-edge strip, fall through: that pointer is a hover, so
  // reveal instead of stalling on the ghost until the mouse leaves.
  if (healHideGhostSlab()) return noteOverlay('cursor-watch')
  // A parked strip is never Settings: let it re-expand.
  if (settingsSurfaceOpen() && islandResting()) leaveSettingsSurface()
  if (settingsSurfaceOpen()) {
    overlayCursorWatchEnteredAt = null
    return
  }
  const display = screen.getDisplayMatching(win.getBounds())
  const layout = liveOverlayLayout()
  const placement = resolvedOverlayPlacementForDisplay(display)
  const rest = overlayHoverRestRect(layout, display)
  const windowVisible = win.isVisible()
  const bounds = win.getBounds()
  const cursor = watchCursor()
  // An explicit Hide parks under the pointer. Reopening from the zone it is still in would undo the Hide.
  if (overlayParkLatched() && islandResting() && pointInRect(cursor, rest)) return
  applyOverlayChrome({ type: 'clear-latch' })
  // overlayCursorWatchHovering is the OS-hover latch: main saw the cursor in the
  // strip or on the bar since the last park. Only a latched reveal parks on leave.
  const step = overlayWatchStep({
    cursor,
    restRect: rest,
    revealedRect: bounds,
    islandResting: islandResting(),
    windowVisible,
    osHoverSeen: overlayCursorWatchHovering,
    hugStub: isIncompleteAskReveal(bounds),
    heldCursor: overlayCursorWatchHeldCursor,
    holdRegion: placement === 'right-edge' ? rightEdgeAnchors.hold(display, cursor) : undefined,
    placement
  })
  if (islandResting() || step.osHoverSeen) rightEdgeUnhoveredRevealAt = null
  // Polling previously bypassed the renderer's 150ms dwell and sent reveal-now on the first tick.
  // A quick menu-bar crossing therefore flashed the whole bar open. Measure continuous native
  // hover before latching it; a leave resets this below. Already-visible reentry stays immediate. OD-23 dwell.
  if (step.action === 'restore' && (islandResting() || !windowVisible)) {
    const now = performance.now()
    overlayCursorWatchEnteredAt ??= now
    if (now - overlayCursorWatchEnteredAt < cursorRevealDwellMs(placement)) return
  }
  overlayCursorWatchEnteredAt = null
  overlayCursorWatchHovering = step.osHoverSeen
  if (step.action === 'restore') {
    const restoredFromParkedRail = islandResting()
    cancelOverlayLeavePark()
    // A pointer reveal opens the island, never a parked Reader: the Reader ignores the pointer, so it would
    // stay open with nothing to park it. The page keeps the Reader for the next explicit reveal.
    if (placement === 'right-edge' && restoredFromParkedRail) rightEdgeSession.noteIslandReveal()
    restoreBarWidth()
    // A band reveal holds the corridor from where the pointer revealed it until the pointer reaches the drawer.
    if (placement === 'right-edge' && restoredFromParkedRail) rightEdgeAnchors.noteReveal(cursor.y)
    notifyOverlayCursorHover(true, restoredFromParkedRail)
    const after = win.getBounds()
    // Transition log only (a hug-stub restore can repeat per tick until the bar settles).
    if (after.width !== bounds.width || after.height !== bounds.height || !windowVisible) {
      mainLog.info(
        `[overlay-watch] reveal cursor=(${cursor.x},${cursor.y}) from=${bounds.width}x${bounds.height}@(${bounds.x},${bounds.y}) to=${after.width}x${after.height}@(${after.x},${after.y}) visible=${windowVisible}`
      )
    }
    noteOverlay('cursor-watch')
  } else if (step.action === 'hover-enter') {
    cancelOverlayLeavePark()
    notifyOverlayCursorHover(true)
  } else if (step.action === 'park') {
    // Renderer spring may park first. Main parks at OVERLAY_LEAVE_PARK_MS so a
    // missed overlayParkAfterHide cannot leave 880×120 up (Ultron c74e389).
    notifyOverlayCursorHover(false)
    if (placement !== 'right-edge' || rightEdgeSession.parkAllowed('pointer-leave')) scheduleOverlayLeavePark()
    mainLog.info(
      `[overlay-watch] leave cursor=(${cursor.x},${cursor.y}) bar=${bounds.width}x${bounds.height}@(${bounds.x},${bounds.y}) park in ${OVERLAY_LEAVE_PARK_MS}ms`
    )
  } else if (
    step.action === 'leave-ignored' &&
    rightEdgeUnhoveredRevealAt !== null &&
    performance.now() - rightEdgeUnhoveredRevealAt >= RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS &&
    rightEdgeSession.parkAllowed('auto-park')
  ) {
    // Revealed without the pointer, which stayed away: report a leave; the page's grace parks unless forced.
    rightEdgeUnhoveredRevealAt = null
    notifyOverlayCursorHover(false)
  }
  overlayCursorWatchHeldCursor = overlayCursorWatchHovering && !islandResting() ? cursor : null
  /* stay / leave-ignored: never setBounds on a stay tick — that was the 40fps hide/reveal stutter */
}

/** `parked`: main already parked the window, so the page renders its rail, not a clipped open drawer. */
function notifyOverlayCursorHover(hovering: boolean, restoredFromParkedRail = false, parked = false): void {
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(IPC.overlayCursorHover, { hovering, restoredFromParkedRail, parked })
  } catch {
    /* renderer gone */
  }
}

function cancelOverlayLeavePark(): void {
  if (!overlayLeaveParkTimer) return
  clearTimeout(overlayLeaveParkTimer)
  overlayLeaveParkTimer = null
}

function scheduleOverlayLeavePark(): void {
  if (overlayLeaveParkTimer) return
  overlayLeaveParkTimer = setTimeout(() => {
    overlayLeaveParkTimer = null
    if (!win || win.isDestroyed() || islandResting() || settingsSurfaceOpen()) return
    if (pointerInIslandOrBar()) return
    parkOverlayAfterHideSpring()
    noteOverlay('cursor-watch')
  }, OVERLAY_LEAVE_PARK_MS)
  overlayLeaveParkTimer.unref?.()
}

/** Island strip or the revealed bar — not the ControlPill. Used when leaving pill/Settings. */
function pointerInIslandOrBar(opts?: { ignoreWindow?: boolean }): boolean {
  if (!win || win.isDestroyed()) return false
  const display = screen.getDisplayMatching(win.getBounds())
  const layout = liveOverlayLayout()
  const rest = overlayHoverRestRect(layout, display)
  const cursor = watchCursor()
  if (pointInRect(cursor, rest)) return true
  // The pill window is not the bar. Expanding it must not count as "pointer in bar".
  if (opts?.ignoreWindow || isMinimized() || islandResting()) return false
  const bounds = win.getBounds()
  // A Settings-tall ghost is not the Ask bar. (900, 600) over 880×1017 must still park 8×2.
  if (isSettingsTallHeight(bounds.height) && !settingsSurfaceOpen()) return false
  const placement = resolvedOverlayPlacementForDisplay(display)
  return (
    decideCursorWatch({
      cursor,
      restRect: rest,
      revealedRect: bounds,
      revealed: true,
      placement,
      holdRegion: placement === 'right-edge' ? rightEdgeAnchors.hold(display, cursor) : undefined
    }) === 'stay'
  )
}

/**
 * Hide/Island must never keep a Settings-tall ghost or a leftover Circle pill.
 * Fresh launch and mouse-away park 8×2. Expand Métis is Bar-only.
 */
function healHideGhostSlab(): boolean {
  if (!win || win.isDestroyed() || onboardingExclusiveLive()) return false
  const layout = liveOverlayLayout()
  if (!overlayUsesHover(layout)) return false
  // Circle pill is Bar-only. Hide + Expand Métis is the 880×1017 ghost.
  if (isMinimized()) {
    if (settingsSurfaceOpen()) leaveSettingsSurface()
    applyOverlayChrome({ type: 'clear-minimized' })
    return parkOverlayAfterHideSpring()
  }
  // Parked Hide/Island with a leftover Settings-tall window (launch activate slab).
  // A refused park (pointer in the strip) returns false so the tick can reveal.
  if (!settingsSurfaceOpen() && islandResting() && isSettingsTallHeight(win.getBounds().height)) {
    return parkOverlayAfterHideSpring()
  }
  return false
}

/** Returns true only when the window was actually parked on this call. */
function parkOverlayAfterHideSpring(force = false): boolean {
  if (!win || win.isDestroyed() || onboardingExclusiveLive()) return false
  if (settingsSurfaceOpen() || (overlayPinned() && !force)) return false
  if (force) applyOverlayChrome({ type: 'drop-pin' })
  // Do not refuse park because the hover latch is stuck. If the pointer is
  // still on the bar or the top-edge strip, stay. An explicit dock close is the exception: its cursor
  // remains inside the disappearing drawer until after the exit spring, so refusing to park would leave
  // a 360px transparent hit target on screen despite the renderer showing only the 52px rail.
  if (!force && pointerInIslandOrBar()) return false
  if (
    !islandResting() &&
    resolvedOverlayPlacementForDisplay(screen.getDisplayMatching(win.getBounds())) === 'right-edge' &&
    !rightEdgeSession.parkAllowed(force ? 'explicit' : 'pointer-leave')
  )
    return false
  cancelOverlayLeavePark()
  const layout = liveOverlayLayout()
  if (!overlayUsesHover(layout)) return false
  const display = screen.getDisplayMatching(win.getBounds())
  const before = win.getBounds()
  const park = parkedOverlayBounds(layout, display)
  currentWidth = park.width
  applyOverlayChrome({ type: 'begin-park' })
  try {
    win.setMinimumSize(1, 1)
  } catch {
    /* headless */
  }
  applyOverlaySurfaceChrome()
  commitParkedOverlayBounds(park)
  overlayCursorWatchHovering = false
  rightEdgeUnhoveredRevealAt = null
  applyOverlayChrome({
    type: 'latch-park',
    latched: force && pointInRect(watchCursor(), overlayHoverRestRect(layout, display))
  })
  applyHideClickThrough()
  // Hide rest is an always-on invisible hairline. Tray hide() must not leave
  // the LSUIElement window gone — hover still needs a live window + watch.
  try {
    if (!win.isVisible()) win.showInactive()
  } catch {
    /* headless */
  }
  if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') notifyOverlayCursorHover(false, false, true)
  if (before.width !== park.width || before.height !== park.height || before.y !== park.y) {
    mainLog.info(
      `[overlay-watch] park ${layout} from=${before.width}x${before.height}@(${before.x},${before.y}) to=${park.width}x${park.height}@(${park.x},${park.y})`
    )
  }
  return true
}

/** Hide rest is click-through so the menu bar stays usable. Island peek and the bar must receive clicks. */
function applyHideClickThrough(): void {
  if (!win || win.isDestroyed()) return
  try {
    const pointer = overlayPointerNow()
    win.setIgnoreMouseEvents(pointer.ignore, pointer.forward ? { forward: true } : undefined)
  } catch { /* headless */ }
}
const overlayClickThrough = (): boolean => overlayPointerNow().ignore
const overlayClickThroughForward = (): boolean => overlayPointerNow().forward
function overlayPointerNow(): ReturnType<typeof overlayMouseIgnore> {
  const live = win && !win.isDestroyed() ? win : null
  const hide = !!live && !settingsSurfaceOpen() && islandResting() && !isMinimized() && !onboardingExclusiveLive() &&
    parkLayoutForDisplay(liveOverlayLayout(), screen.getDisplayMatching(live.getBounds())) === 'hide'
  return overlayMouseIgnore({ platform: process.platform, hideClickThrough: hide,
    pointerOverAir: overlayPointerOverAir, onboardingLive: onboardingExclusiveLive() })
}
/**
 * Re-park after a layout switch. It is not an explicit Hide, so it never carries an earlier Hide's park
 * latch: a pointer that reaches the new park's reveal band before any watch tick sampled it away reveals.
 */
function parkOverlayForLayoutChange(): void {
  if (!win || win.isDestroyed()) return
  const display = screen.getDisplayMatching(win.getBounds())
  const park = parkedOverlayBounds(liveOverlayLayout(), display)
  overlayCursorWatchHovering = false
  currentWidth = park.width
  applyOverlayChrome({ type: 'layout-park' })
  commitParkedOverlayBounds(park)
  notifyOverlayCursorHover(false, false, resolvedOverlayPlacementForDisplay(display) === 'right-edge')
}

/** Pin the overlay to its selected physical placement on its current display. The historic IPC name
 * remains for renderer compatibility; top-center preserves the existing notch-aware behavior. */
function anchorTopCenter(): void {
  if (!win) return
  if (onboardingExclusiveLive()) {
    applyExclusiveOnboardingStage(win)
    return
  }
  // Hide/island already parked: re-apply the rest rect. Do not slide a hide rest down to
  // islandSafeTop (~39) — that was the 560×103 stub at Y=39.
  if (islandResting() && overlayUsesHover(liveOverlayLayout())) {
    overlayCursorWatchHovering = false
    parkOverlayAfterHideSpring()
    return
  }
  const display = screen.getDisplayMatching(win.getBounds())
  if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') {
    applyRightEdgeBounds(islandResting() ? 'rest' : 'open', display)
    return
  }
  const b = win.getBounds()
  const { x, y } = overlayPositionForDisplay(b.width, b.height, liveOverlayLayout(), display, ISLAND_TOP_MARGIN)
  userAnchor.set(y) // resizeTo slides against this, so a growing bar returns to the top edge when it shrinks
  win.setBounds({ x, y, width: b.width, height: b.height }, false)
}

/** Reveal from the auto-hide peek: widen to the full bar and grow height downward from the same
 *  safe Y. Leave collapse is the inverse (resizeTo with peek height, same Y). */
function restoreBarWidth(): void {
  if (!win || onboardingExclusiveLive()) return
  // Do not un-park Hide just to bounce off Settings. That left islandResting
  // false on a 880×1017 slab so mouse-away could not park 8×2.
  if (settingsSurfaceOpen()) return
  cancelOverlayLeavePark()
  applyOverlayChrome({ type: 'reveal' })
  applyHideClickThrough()
  // macOS stays pinned. Windows and Linux float only when Settings asks, so a reveal does not cover other apps.
  const pinReveal = process.platform === 'darwin' || getSettings().keepOnTop === true
  try {
    if (pinReveal) win.setAlwaysOnTop(true, 'screen-saver')
    else win.setAlwaysOnTop(false)
  } catch {
    /* headless */
  }
  const display = screen.getDisplayMatching(win.getBounds())
  const b = win.getBounds()
  const layout = liveOverlayLayout()
  const placement = resolvedOverlayPlacementForDisplay(display)
  let next: Electron.Rectangle
  if (placement === 'right-edge') {
    // Bounds first, then visibility and chrome (revealOverlaySurface finds them already applied).
    rightEdgeAnchors.noteReveal(null)
    next = applyRightEdgeBounds('open', display)
  } else {
    // Hide/Island reveal keeps the 120 Ask floor. Never Math.max a leftover Settings 800+ slab
    // (Ultron 880×1017 Expand Métis). Bar idle hugs the bar.
    let revealedHeight = overlayUsesHover(layout)
      ? askRevealHeight({ currentHeight: b.height, lastBarHeight, minReveal: ASK_REVEAL_MIN_HEIGHT_PX })
      : rememberBarContentHeight(Math.max(lastBarHeight, BAR_HEIGHT), BAR_IDLE_HEIGHT_PX)
    if (isSettingsTallHeight(revealedHeight))
      revealedHeight = overlayUsesHover(layout) ? ASK_REVEAL_MIN_HEIGHT_PX : BAR_IDLE_HEIGHT_PX
    const wasBarWidth = currentWidth === BAR_WIDTH
    currentWidth = BAR_WIDTH
    const y = resizeTopFor(display, liveOverlayLayout(), false, revealedHeight)
    const x = wasBarWidth ? b.x : recenterXForWidth(b.x, b.width, BAR_WIDTH, display.workArea, 0)
    next = { x, y, width: BAR_WIDTH, height: revealedHeight }
  }
  revealOverlaySurface(win, next, applyOverlaySurfaceChrome)
}

function repairOverlayBoundsForReveal(): void {
  if (!win || win.isDestroyed() || onboardingExclusiveLive()) return
  const b = win.getBounds()
  const display = screen.getDisplayMatching(b)
  // Right-edge rects lie inside the work area by construction; a generic height clamp would cut the drawer.
  if (!settingsSurfaceOpen() && resolvedOverlayPlacementForDisplay(display) === 'right-edge') {
    applyRightEdgeBounds(islandResting() ? 'rest' : 'open', display)
    return
  }
  const { workArea } = display
  const height = clampHeight(b.height, workArea.height)
  const visible =
    b.x + b.width > workArea.x &&
    b.x < workArea.x + workArea.width &&
    b.y + b.height > workArea.y &&
    b.y < workArea.y + workArea.height
  if (visible && height === b.height) return
  const x = visible ? b.x : clampAxis(b.x, b.width, workArea.x, workArea.width)
  const y = visible
    ? Math.min(b.y, workArea.y + workArea.height - height - 8)
    : clampAxis(b.y, height, workArea.y, workArea.height)
  win.setBounds({ ...b, x, y, height }, false)
}

/**
 * MQA-286 — tray / dock / IPC Settings must use a full Settings window, never Hide 8×2 or Island peek.
 * Closing Settings calls leaveSettingsSurface then setWindowMode, which re-parks Hide/Island.
 */
function applySettingsSurface(): void {
  if (!win || win.isDestroyed() || onboardingExclusiveLive()) return
  applyOverlayChrome({ type: 'open-settings' })
  currentWidth = SETTINGS_WINDOW_MIN.width
  try {
    win.setMinimumSize(SETTINGS_WINDOW_MIN.width, SETTINGS_WINDOW_MIN.height)
  } catch {
    /* headless */
  }
  const display = screen.getDisplayMatching(win.getBounds())
  const rect = fitSettingsSurface(
    settingsOpenRect(getDisplayMetrics(display), ISLAND_TOP_MARGIN),
    display.workArea.height,
    BAR_MIN_HEIGHT
  )
  openOverlaySettingsSurface(win, rect, applyOverlaySurfaceChrome)
  applyHideClickThrough()
}

function leaveSettingsSurface(): void {
  const hover = overlayUsesHover(liveOverlayLayout())
  applyOverlayChrome({ type: 'leave-settings', hover })
  lastBarHeight = rememberBarContentHeight(lastBarHeight, BAR_IDLE_HEIGHT_PX)
  if (hover) startOverlayCursorWatch()
  if (!win || win.isDestroyed()) return
  try {
    win.setMinimumSize(1, 1)
  } catch {
    /* headless */
  }
  applyOverlaySurfaceChrome()
}

// Re-center the compact bar on its current display. The old fixed 'settings' window-mode was removed —
// settings renders as a panel under the bar now, so the window only ever lives in 'bar' mode.
function setWindowMode(): void {
  if (!win) return
  if (onboardingExclusiveLive()) {
    applyExclusiveOnboardingStage(win)
    return
  }
  if (islandResting()) {
    const display = screen.getDisplayMatching(win.getBounds())
    const park = parkedOverlayBounds(liveOverlayLayout(), display)
    currentWidth = park.width
    commitParkedOverlayBounds(park)
    applyHideClickThrough()
    applyOverlaySurfaceChrome()
    return
  }
  const display = screen.getDisplayMatching(win.getBounds())
  const { workArea } = display
  const b = win.getBounds()
  // lastBarHeight was measured on whatever display the bar was on at the time. The renderer sends
  // windowMode('bar') on every mount — including the reload after a renderer crash — which can land after
  // the overlay has moved to a shorter monitor, so re-apply that monitor's ceiling instead of restoring a
  // height it cannot show (resizable:false leaves no manual way back).
  // Settings 800+ must not come back as a gray slab under an idle Bar.
  const height = rememberBarContentHeight(lastBarHeight, BAR_IDLE_HEIGHT_PX)
  try {
    win.setBackgroundColor(OVERLAY_REST_BACKGROUND)
  } catch {
    /* headless */
  }
  try {
    win.setOpacity(hideParkWindowOpacity(liveOverlayLayout(), islandResting() && !isMinimized()))
  } catch {
    /* headless / lifted placement stub */
  }
  if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') {
    applyRightEdgeBounds('open', display)
    return
  }
  const nextHeight = clampHeight(height, workArea.height)
  const y = resizeTopFor(display, liveOverlayLayout(), islandResting(), nextHeight) // not Settings' b.y
  const x = recenterXForWidth(b.x, b.width, currentWidth, workArea, 16)
  win.setBounds({ x, y, width: currentWidth, height: nextHeight }, false)
}

const reveals = createRevealTrace({
  audit: auditLog,
  window: () => win,
  layout: liveOverlayLayout,
  parked: () => islandResting()
})

/** Self-heal a null `win` (e.g. a one-time createWindow() throw during boot) by retrying the window
 *  creation once at call time, instead of leaving window-dependent hotkeys dead for the process
 *  lifetime. Callers that previously did `if (!win) return` should call this instead. A heal is audited
 *  as `reveal`, and a failed heal as `app.error.window_create`. */
function ensureWindow(): BrowserWindow | null {
  if (win && !win.isDestroyed()) return win
  return reveals.trace('ensure-window', () => {
    win = null // a destroyed-but-non-null win is just as dead as null — treat it the same before recreating
    try {
      createWindow()
    } catch (e) {
      mainLog.error('[recover] createWindow retry failed:', e)
      auditLog('app.error.window_create', { message: e, recoveryStatus: 'retry_pending' })
    }
    return win
  })
}

/** The page's right-edge surface and pins (right-edge-session.ts); a leave-park the pins refused retries once they clear. */
const rightEdgeSession = createRightEdgeSession({
  surface: currentRightEdgeSurface,
  send: (surface) => {
    if (win && !win.isDestroyed()) win.webContents.send(IPC.rightEdgeSurface, surface)
  },
  onPinsCleared: scheduleOverlayLeavePark,
  onReaderChange: applyRightEdgeReaderBounds,
  log: (line) => mainLog.info(line)
})

/** The open page moved between the island and the Reader: its window takes the new surface's rect first, and
 *  the page crossfades once its report is answered (spec v3 §6). A parked window keeps its rest. */
function applyRightEdgeReaderBounds(reader: boolean): void {
  if (reader) cancelOverlayLeavePark()
  if (!win || win.isDestroyed() || islandResting() || settingsSurfaceOpen()) return
  const display = screen.getDisplayMatching(win.getBounds())
  if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') applyRightEdgeBounds('open', display)
}

/** A window blur parks an open Reader, like an explicit Hide. A tray click blurs the window first, so the tray
 *  toggle that follows within RE_BLUR_TOGGLE_GRACE_MS is that Hide (toggleOverlayVisibility). */
function parkRightEdgeReaderOnBlur(): void {
  if (!win || win.isDestroyed() || islandResting() || !rightEdgeSession.readerPending()) return
  if (!parkOverlayAfterHideSpring(true)) return
  rightEdgeSession.noteBlurPark(performance.now())
  startOverlayCursorWatch()
  noteOverlay('toggle')
}

function currentRightEdgeSurface(): RightEdgeSurfaceState {
  const display = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()
  const others = screen
    .getAllDisplays()
    .filter((other) => other.id !== display.id)
    .map((other) => other.bounds)
  const metrics = getDisplayMetrics(display)
  const anchor = rightEdgeAnchors.fraction(display)
  const state = rightEdgeSurfaceState({
    placement: liveOverlayPlacement(),
    layout: liveOverlayLayout(),
    resting: islandResting(),
    metrics,
    otherDisplays: others,
    anchor
  })
  return state.surface === 'island' && rightEdgeSession.readerPending() ? { ...state, surface: 'reader' } : state
}

const overlayRevealLog = createOverlayRevealLog({
  now: () => performance.now(),
  log: (line) => mainLog.info(line),
  audit: auditLog
})

/** M2-0431: called after anything that may reveal or park the overlay. It reads the window's actual state, so
 *  a refused or repeated action logs nothing; a transition is logged with its cause, and a reveal that parks
 *  within 2 s with no click or keypress is audited as overlay.flash. */
function noteOverlay(cause: OverlayTransitionCause): void {
  if (!win || win.isDestroyed()) return
  overlayReconciler.captureDesired()
  rightEdgeSession.push()
  const b = win.getBounds()
  const c = screen.getCursorScreenPoint()
  const context = {
    placement: resolvedOverlayPlacementForDisplay(screen.getDisplayMatching(b)),
    layout: liveOverlayLayout()
  }
  const detail = `bounds=${b.width}x${b.height}@(${b.x},${b.y}) cursor=(${c.x},${c.y})`
  if (islandResting() || !win.isVisible()) overlayRevealLog.parked(cause, context, detail)
  else overlayRevealLog.revealed(cause, context, detail)
}

/**
 * The ONE deliberate, user-initiated focus grab in this file (MQA-275 / Phase 1d of the island rebuild:
 * "never steals focus" except a deliberate ask). `show()` (unlike `showInactive()`) activates the window
 * on both macOS and Windows, stealing focus from whatever app the user was typing in — acceptable ONLY
 * when the user just explicitly asked to type into the overlay (the `ask` hotkey, or the show/hide
 * toggle's reveal, which always opens `ask` immediately after). Every other reveal in this file must call
 * `showInactive()` instead — enforced by `no-show-steals-focus.contract.test.ts`, which greps this file
 * for bare `.show()` calls and fails on any occurrence outside this function.
 */
function showForAsk(w: BrowserWindow): void {
  w.show()
  w.focus()
}

/**
 * The third deliberate focus grab (owner decision D-10): the voice-action confirmation card. It is user-initiated
 * (a physical hold, then a spoken request), the person is looking at the card, and Return is guarded (ignored in
 * the first 300 ms, held or repeated; main enforces it too). Focus returns to the previous app afterwards.
 * Reached only through voice/confirm-focus.ts for a proposed card; enforced by no-show-steals-focus.contract.test.ts.
 */
function showForConfirm(w: BrowserWindow): void {
  reveal('hotkey') // the hold chord is a hotkey: un-park the Hide/island overlay first, without activating it
  w.show()
  w.focus()
}

/**
 * FITO-185-P / FITO-185-T: first-run exclusive tour must activate. Bounds-only exclusive
 * (no SFS on Electron 43+, FITO-185-S) stayed behind Finder with showInactive — Tony FAIL
 * cf2f67d: music + forever Loading, desktop visible, no lady+planet. Allowed second
 * exception beside showForAsk; enforced by no-show-steals-focus.contract.test.ts.
 */
function showForExclusiveOnboarding(w: BrowserWindow): void {
  applyOverlayAlwaysOnTop(w)
  try {
    w.setOpacity(1)
    w.moveTop()
  } catch {
    /* headless */
  }
  w.show()
  w.focus()
}

function sendHotkey(action: HotkeyAction): void {
  const w = ensureWindow()
  if (!w) return
  const listeningActive = isMeetingListening()
  if (action === 'toggle-listen' && !listeningActive && !meetingAutoStart.acceptToggle()) return
  if (action === 'settings') applySettingsSurface()
  if (action === 'settings') {
    if (!w.isVisible()) w.showInactive()
    noteOverlay('settings')
    w.webContents.send(IPC.hotkey, action)
    return
  }
  if (action === 'toggle-listen' && !listeningActive && !w.isVisible()) {
    // Showing/restoring revokes unused grants synchronously: mint only after that, or the start grant is lost.
    let routed = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    const routeAfterShow = (): void => {
      if (routed) return
      if (w.isDestroyed() || !w.isVisible()) return
      routed = true
      if (timeout) clearTimeout(timeout)
      w.removeListener('show', routeAfterShow)
      w.removeListener('restore', routeAfterShow)
      if (isMeetingListening()) return
      const frame = currentMainActivationFrame()
      if (!frame || !meetingStartActivationAuthority.mint(frame, MEETING_START_ACTION)) return
      w.webContents.send(IPC.hotkey, action)
      meetingAutoStart.noteDelivered()
    }
    w.once('show', routeAfterShow)
    w.once('restore', routeAfterShow)
    reveal('hotkey', { focus: false })
    if (!routed) {
      timeout = setTimeout(() => {
        if (routed) return
        routed = true
        w.removeListener('show', routeAfterShow)
        w.removeListener('restore', routeAfterShow)
      }, 1_000)
    }
    return
  }
  if (!w.isVisible() || islandResting()) {
    // The ask hotkey opens the composer, so it reveals the island even over a parked Reader.
    if (action === 'ask' && islandResting()) rightEdgeSession.noteIslandReveal()
    reveal('hotkey', { focus: action === 'ask' })
  }
  if (action === 'toggle-listen' && !listeningActive) {
    const frame = currentMainActivationFrame()
    if (frame) meetingStartActivationAuthority.mint(frame, MEETING_START_ACTION)
  }
  if (action === 'toggle-listen') meetingAutoStart.noteDelivered()
  w.webContents.send(IPC.hotkey, action)
}

// Tie-breaker for persistCrash's filename: two crashes landing in the same millisecond (e.g. a renderer
// ErrorBoundary catch and a main-process onFatal firing back-to-back) would otherwise collide on
// `crash-${Date.now()}.log` and silently clobber one report. Monotonic per-process, resets on relaunch —
// fine, since it only has to be unique within one run's batch of writes.
let crashSeq = 0
const allowRendererCrashFile = createRendererCrashThrottle()

/**
 * Log + audit + dump any crash (main-process fatal or a renderer ErrorBoundary catch) to a shared sink.
 * Redact BEFORE writing to any sink — an error stack/message routinely embeds the data involved in the
 * failing operation, so mainLog and auditLog (both persistent) must never see the raw value, same as the
 * crash-*.log dump below. Best-effort: logging must never throw out of a crash handler.
 */
function persistCrash(kind: CrashKind, detail: string, shortMessage: string, context?: RendererCrashContext): void {
  try {
    const redactedDetail = redactSecrets(detail)
    mainLog.error(`[${kind}]`, redactedDetail)
    auditLog('app.crash', crashDetail(kind, { message: redactSecrets(shortMessage), ...context }))
    writeFileSync(
      join(app.getPath('userData'), `crash-${Date.now()}-${crashSeq++}.log`),
      `${new Date().toISOString()} ${kind}\n${redactedDetail}\n`,
      { mode: 0o600 }
    )
    void pruneCrashLogs(app.getPath('userData')) // D10-13: keep the newest 5 in-session, not only at boot
  } catch {
    /* logging is best-effort — never throw out of the crash handler */
  }
}

/**
 * Reload the overlay's content, catching and auditing a failed loadURL instead of letting it become an
 * unhandled rejection. Shared by the automatic render-process-gone reload and the halted dialog's manual
 * Reload button (lifecycle/render-loop-halted-dialog.ts).
 */
function reloadOverlay(target: BrowserWindow): void {
  if (target === win) hardStopInputSession('owner-replaced')
  target.loadURL(overlayRendererUrl()).catch((err) => {
    const message = redactSecrets(err instanceof Error ? err.message : String(err))
    mainLog.error('[renderer-gone] reload failed:', message)
    auditLog('app.error.reload_failed', { message, recoveryStatus: 'unrecovered' })
  })
}

function restartMetisWindow(): void {
  if (captureActiveForWindowRestart()) return
  const w = ensureWindow()
  if (!w) return
  try {
    w.webContents.forcefullyCrashRenderer()
  } catch (err) {
    mainLog.warn('[tray] restart window crash request failed:', err instanceof Error ? err.message : String(err))
  }
  reloadOverlay(w)
}

function revealLegacyEnabled(): boolean {
  return revealLegacyFlagEnabled(process.env, process.argv)
}

function legacyReveal(reason: RevealReason, options: { focus: boolean }): void {
  const w = ensureWindow()
  if (!w) return
  legacyRevealWindow(reason, options, w, (target) => showForAsk(target as BrowserWindow))
}

/** A keyboard/tray/relaunch reveal of the right-edge dock opens the page's drawer too (never a stretched
 *  rail) and parks again once the pointer stays away. Top-center reveals are unchanged. */
function revealRightEdgeDockInPage(): void {
  if (!win || win.isDestroyed() || islandResting() || settingsSurfaceOpen() || !overlayUsesHover(liveOverlayLayout()))
    return
  if (resolvedOverlayPlacementForDisplay(screen.getDisplayMatching(win.getBounds())) !== 'right-edge') return
  if (!overlayCursorWatchTimer) startOverlayCursorWatch()
  overlayCursorWatchHovering = false
  rightEdgeUnhoveredRevealAt = performance.now()
  notifyOverlayCursorHover(true, true)
}

/** Keyboard/tray/relaunch reveal of top-center Hide/Island: the page paints it; main holds it until a pointer visits and leaves. */
function revealTopCenterHoverInPage(): void {
  if (!win || win.isDestroyed() || islandResting() || settingsSurfaceOpen() || !overlayUsesHover(liveOverlayLayout()))
    return
  if (resolvedOverlayPlacementForDisplay(screen.getDisplayMatching(win.getBounds())) === 'right-edge') return
  if (!overlayCursorWatchTimer) startOverlayCursorWatch()
  notifyOverlayCursorHover(true)
}

const revealController = createRevealController({
  ensureWindow,
  legacyRevealEnabled: revealLegacyEnabled,
  legacyReveal,
  presenterState,
  cancelPendingRepark: cancelOverlayLeavePark,
  restoreInteractiveLayout: () => {
    if (settingsSurfaceOpen()) leaveSettingsSurface()
    applyOverlayChrome({ type: 'clear-minimized' })
    restoreBarWidth()
    revealRightEdgeDockInPage()
    revealTopCenterHoverInPage()
  },
  repairOffscreenBounds: repairOverlayBoundsForReveal,
  disableClickThrough: () => {
    try { overlayPointerOverAir = false; win?.setIgnoreMouseEvents(false) } catch { /* headless */ }
  }
})

function reveal(reason: RevealReason, options: { focus?: boolean } = {}): void {
  if (quitTrace.quitRequested) quitTrace.mark('WINDOW_REVEAL_DURING_QUIT')
  reveals.trace(reason, () => {
    revealController.reveal(reason, options)
  })
  noteOverlay(reason === 'hotkey' ? 'hotkey' : 'toggle') // tray, relaunch, activate, notification: a show request
}

function writeSmokeParkState(w: Electron.BrowserWindow): void {
  try {
    writeFileSync(
      join(app.getPath('userData'), 'smoke-park-state.json'),
      JSON.stringify({
        at: Date.now(),
        parked: islandResting() === true,
        visible: !w.isDestroyed() && w.isVisible(),
        layout: liveOverlayLayout()
      })
    )
  } catch {
    /* smoke sensor is best-effort */
  }
}

/** Park (or hide) for packaged-smoke RV prepare, and latch the park against cursor-watch restore. */
function handleSmokeReopenProbe(commandLine: readonly string[]): boolean {
  if (process.env.ASKTOTO_SMOKE_REOPEN_PROBE !== '1') return false
  const action = smokeReopenAction(commandLine)
  if (!action) return false

  const w = ensureWindow()
  if (!w) return true
  // HIST leaves Settings/History surfaces that refuse park; clear before force-park.
  if (settingsSurfaceOpen()) leaveSettingsSurface()
  if (action === 'park-window' || action === 'hide-window') {
    if (!parkOverlayAfterHideSpring(true)) w.hide()
    noteOverlay('toggle')
    // Hosted macOS keeps the pointer in the top-edge strip; cursor watch would otherwise
    // restore the bar before the reopen probe snapshots parked===true.
    stopOverlayCursorWatch()
    writeSmokeParkState(w)
    return true
  }

  if (!parkOverlayAfterHideSpring(true)) w.hide()
  noteOverlay('toggle')
  stopOverlayCursorWatch()
  writeSmokeParkState(w)
  toggleVisible('tray')
  return true
}

// --- Screen capture (identity, revocation and reuse live in features/screen-observation) --------------------
type CapturedScreen = { image: string; width: number; height: number; dispId: number; displayMismatch: boolean }

async function captureScreenshotOnce(displayId: number, region?: ScreenRegion): Promise<CapturedScreen & OcrCopy> {
  const disp = screen.getAllDisplays().find(({ id }) => id === displayId)
  if (!disp) throw new Error('The selected display changed before Métis could capture it. Try again.')
  const sf = disp.scaleFactor || 1
  // Vision copy: 1280px q72 JPEG (faster upload, less prefill). On-device OCR reads a sharper copy (ocrCapture).
  const VISION_MAX_EDGE = 1280
  const VISION_JPEG_Q = 72
  const CAPTURE_EDGE = ocrCapture.maxEdge(VISION_MAX_EDGE)
  const fullW = Math.round(disp.size.width * sf)
  const fullH = Math.round(disp.size.height * sf)
  const capScale = region ? 1 : Math.min(1, CAPTURE_EDGE / Math.max(fullW, fullH)) // a region is cropped at full resolution first
  const thumbnailSize = {
    width: Math.max(1, Math.round(fullW * capScale)),
    height: Math.max(1, Math.round(fullH * capScale))
  }
  // `not-determined` must still reach desktopCapturer: on macOS the tiny ScreenCaptureKit probe is what
  // registers this app with TCC and lets the system show its first permission prompt. A known denial,
  // however, cannot recover by retrying and must never fall through to a text-only vision answer.
  const accessStatus = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
  if (process.platform === 'darwin' && accessStatus !== 'granted' && accessStatus !== 'not-determined') {
    throw new Error(screenCaptureUnavailableMessage(process.platform, accessStatus))
  }
  const sources = await getScreenSourcesWithRetry(
    () => desktopCapturer.getSources({ types: ['screen'], thumbnailSize }),
    isUsableScreenSource,
    {
      onError: (error, attempt) =>
        mainLog.warn(
          `[capture] getSources failed (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}`
        )
    }
  )
  // Match the source to the display under the cursor. With one available source it is necessarily the
  // requested display. With several, never fall back to an arbitrary one: sending another monitor to a
  // provider is worse than asking the user to retry after a display-topology change.
  // MQA-110: this real capture just proved whether screen recording works right now — fold that back
  // into the readiness cache so a permission revoked after the boot probe stops reporting stale 'granted'.
  noteScreenCaptureOutcome(sources.length > 0)
  screenPerm.screenPermission().noteOutcome(sources.length > 0)
  const matched = sources.find((s) => String(s.display_id) === String(disp.id))
  if (!matched && sources.length > 1) {
    auditLog('capture.display_mismatch', {
      requested: String(disp.id),
      available: sources.map((s) => String(s.display_id))
    })
    throw new Error('Métis could not identify the selected display. Check your display connection and try again.')
  }
  const src = matched ?? sources[0]
  if (!src) {
    // Diagnose WHY before failing: a missing/revoked Screen Recording grant is by far the most common
    // cause, and it needs a specific, actionable message (macOS also requires an app RESTART after
    // granting — a fresh grant doesn't reach an already-running ScreenCaptureKit session).
    const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
    throw new Error(screenCaptureUnavailableMessage(process.platform, status))
  }
  let img = src.thumbnail
  if (region) img = cropNormalizedRegion(img, region)
  const ocrImage = ocrCapture.copyOf(img, VISION_MAX_EDGE)
  const sz = img.getSize()
  const maxEdge = Math.max(sz.width, sz.height)
  if (maxEdge > VISION_MAX_EDGE) {
    const scale = VISION_MAX_EDGE / maxEdge
    img = img.resize({ width: Math.round(sz.width * scale), height: Math.round(sz.height * scale) })
  }
  const jpeg = img.toJPEG(VISION_JPEG_Q)
  const size = img.getSize()
  if (size.width < 1 || size.height < 1 || jpeg.length < 1) {
    throw new Error('Screen capture returned an empty image. Try again in a moment.')
  }
  // MQA-081: a single source is NOT proof it is the requested display — getScreenSourcesWithRetry drops zero-pixel
  // sources, so the cursor's own monitor can be filtered out (asleep/waking, HDR switch, protected content) while another
  // survives. Flag it (CaptureResult's field; the renderer's soft "captured a different monitor" notice consumes it)
  // rather than send the other monitor to the vision provider silently. A blank display_id proves nothing: no mismatch.
  const capturedId = String(src.display_id ?? '')
  const displayMismatch = !matched && capturedId !== ''
  // Report the display actually captured, not the one requested: that makes getScreenshot's "captured a different
  // display" guard a real check, and keeps a wrong-monitor frame from being cached under the cursor's display.
  const dispId = /^\d+$/.test(capturedId) ? Number(capturedId) : disp.id
  return { image: jpeg.toString('base64'), width: size.width, height: size.height, dispId, displayMismatch, ocrImage }
}

/** The one wording for the one promise. getScreenshot() throws it when Private View blocks a LIVE capture;
 *  IPC.askStart sends it verbatim when it refuses an already-captured frame (MQA-182). Keeping both on the
 *  same string is what lets the renderer's /private view/i copy paths recognise either one. */
const PRIVATE_VIEW_BLOCKED_MESSAGE =
  'Private View is on — screen capture is blocked. Turn it off to let Métis see your screen.'

/** Thrown by getScreenshot() when Private View is on — lets callers show a specific message instead of a
 *  generic capture failure. */
class PrivateViewBlockedError extends Error {
  constructor() {
    super(PRIVATE_VIEW_BLOCKED_MESSAGE)
    this.name = 'PrivateViewBlockedError'
  }
}

let contextGrants: ContextGrants | null = null

const screenMarks = createScreenMarksRuntime((m) => mainLog.warn(m), assertMainWindow) // G43 marks + annotation windows
/** Admission, identity, reuse and revocation of every screen capture (G16, features/screen-observation). */
const screenObservation = createScreenObservation({
  ...screenMarks.hooks,
  captureOnce: (request) => captureScreenshotOnce(request.displayId, request.region).then(ocrCapture.remember),
  cursorDisplayId: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id,
  privateViewOn,
  privateViewBlockedError: () => new PrivateViewBlockedError(),
  screenAccess: () =>
    process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : windowsScreenStatus(),
  backgroundAllowed: () => getSettings().backgroundScreenContext === true,
  prewarmAllowed: () => getSettings().screenHoverPrewarm === true,
  onSourceChange: (sourceId, at) => {
    currentMeetingContexts()?.observeScreen(sourceId, at)
    if (sourceId === null) void contextGrants?.revokeAll('screen_revoked') // stop, sign-out, lock, Private View
  },
  audit: (event, data) => auditLog(event, data)
})

/** The one way to take a frame. The phase names the trigger; an unknown phase is not admitted (idle = no capture). */
function getScreenshot(phase?: string, scope?: ScreenScope) {
  return screenObservation.capture({ reason: captureReasonForPhase(phase) ?? 'unadmitted', phase, scope })
}

/** Fill the cache + warm the OS capture pipeline ahead of a real ask. Fire-and-forget; auth-gated. */
function prewarmCapture(): void {
  if (!requireAuth()) return
  getScreenshot('prewarm').catch(() => {
    /* best-effort warm */
  })
}

/** Isolated vision ask for the Settings self-check. Never askStart, never overlay chat, never a teammate push. */
function askVisionForScreenCheck(backend: 'local' | 'api', image: string): Promise<{ text: string; label: string }> {
  const s = getSettings()
  const req: AskStart = {
    id: `screen-check-${Date.now()}`,
    mode: 'vision',
    prompt: VISION_CHECK_PROMPT,
    image,
    history: []
  }
  if (backend === 'local') {
    if (!localModelAllowedByPolicy(getActiveModelPolicy(s), s.localLlm.modelId)) {
      return Promise.reject(new Error('The selected provider is not allowed by the fleet model policy.'))
    }
    return collectVisionStream((handlers) =>
      createStream({
        providerId: 'local',
        kind: 'local',
        apiKey: '',
        model: s.localLlm.modelId,
        temperature: 0,
        idleMs: 90_000,
        maxOutputTokens: 80,
        system: VISION_CHECK_SYSTEM,
        req,
        handlers: {
          onDelta: handlers.onDelta,
          onDone: () => handlers.onDone(),
          onError: handlers.onError
        }
      })
    ).then((text) => ({ text, label: PROVIDERS.local.label }))
  }
  const provider = s.provider
  if (provider === 'local') {
    return Promise.reject(new Error('No API provider is selected.'))
  }
  const def = PROVIDERS[provider]
  const key = def.kind === 'cli' ? '' : getApiKey(provider)
  const allowed = narrowAllowedForCapability(s, getAllowedProviders(), 'askChat', [...CLI_PROVIDER_IDS, 'local'])
  if (allowed && !allowed.includes(provider)) {
    return Promise.reject(new Error('The selected provider is not allowed by the fleet model policy.'))
  }
  const preManagedModel =
    provider === 'dust'
      ? (s.providerModels['dust'] || '').trim() || def.defaultModel
      : applyInteractiveGuardrail(
          provider,
          'base',
          resolveModelTier(provider, s.providerModels, s.providerModelsThinking, 'base', s.providerModelsDeep) ||
            def.fastModel
        )
  const model =
    def.kind === 'cli'
      ? preManagedModel
      : holdTierClass(provider, 'base', preManagedModel, resolveManagedModel(s, 'askChat', provider, preManagedModel))
  return collectVisionStream((handlers) =>
    createStream({
      providerId: provider,
      kind: def.kind,
      apiKey: key,
      baseURL: providerBaseUrl(provider, s),
      workspaceId: s.dustWorkspaceId,
      refreshDustAuth: provider === 'dust' ? makeRefreshDustAuth(s) : undefined,
      model,
      temperature: 0,
      idleMs: 45_000,
      maxOutputTokens: 80,
      freshConversation: true,
      system: VISION_CHECK_SYSTEM,
      req,
      handlers: {
        onDelta: handlers.onDelta,
        onDone: () => handlers.onDone(),
        onError: handlers.onError
      }
    })
  ).then((text) => ({ text, label: def.label }))
}

// --- Background screen preprocessing (M13) ---------------------------------------------------------------
// On-device pre-analysis of the screen on window/content change, so a "what's on my screen" ask answers from
// a pre-computed description instead of a cold capture + image round trip. All the privacy/cost guardrails
// live in screen-preprocess.ts; this just wires it to the app's real capture, settings, and local runtime.
const screenPreprocess: ScreenPreprocess = createScreenPreprocess({
  getScreenshot,
  getSettings: () => {
    const s = getSettings()
    return { backgroundScreenContext: s.backgroundScreenContext, localLlm: s.localLlm }
  },
  localReady: () => localBaseReady(getSettings(), getAllowedProviders()),
  authorized: requireAuth,
  currentDisplayId: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id,
  privateViewOn,
  ensureLocalRuntimeStarted,
  allowSpeculativeLocalWork: speculativeLocalWorkAllowed,
  runtime: {
    baseURL: () => localRuntime.baseURL(),
    sessionKey: () => localRuntime.sessionKey(),
    markActivity: () => localRuntime.markActivity(),
    beginStream: () => localRuntime.beginStream(),
    endStream: () => localRuntime.endStream(),
    activeStreams: () => localRuntime.activeStreams()
  },
  startWatcher: (onChange) =>
    startForegroundWatcher(onChange, {
      onError: (message) => mainLog.warn(`[screen-preprocess] watcher: ${message}`)
    }),
  ...ocrCapture.preprocessDeps, // on-device OCR lines + picture regions before any VLM caption (features/screen-ocr)
  extractScreenText: screenOcr.read,
  // macOS: never let this background loop be the thing that asks for Screen Recording at boot.
  // Undefined off darwin: Windows has no queryable screen grant and its capture prompts nothing.
  screenCaptureGranted:
    process.platform === 'darwin' ? () => systemPreferences.getMediaAccessStatus('screen') === 'granted' : undefined,
  // G16: reading the generation also notices a Screen Recording grant or Private View change nothing announced.
  observationGeneration: () => {
    screenObservation.reconcile()
    return screenObservation.generation()
  },
  log: (level, message) => (level === 'warn' ? mainLog.warn(message) : mainLog.info(message)),
  audit: (event, data) => auditLog(event as Parameters<typeof auditLog>[0], data)
})

/**
 * The ONE place that reconciles background screen preprocessing with reality. Call it from every event
 * that can change canRun(): boot, a settings write, sign-in, session clear, the local-model download
 * landing, and the onboarding permission request (on macOS the Screen Recording grant is part of
 * eligibility — MQA-209). Safe to call repeatedly — it's a no-op when the running state already matches.
 *
 * Auth is not re-checked here: it is a dep of the engine's own eligibility (screen-preprocess.ts), so the
 * lifecycle and the `backgroundScreenReady` flag Settings renders read one expression instead of two that
 * drifted apart (MQA-178/MQA-179).
 */
function refreshScreenPreprocess(): void {
  screenObservation.reconcile() // Private View and the Screen Recording grant, before the engine re-reads them
  screenPreprocess.refresh()
}

/** Revoke every privileged surface that outlives one IPC call at a session boundary. */
function revokePrivilegedSurface(): void {
  hardStopInputSession('auth-revoked')
  screenObservation.revoke('signed-out') // a pending capture, OCR or description dies with the session
  refreshScreenPreprocess() // stops the watcher child, the 6s tick and the cached description
  invalidateCloudSttOwner() // closes authenticated live-speech sockets and invalidates their callbacks
  closeIntelligenceWindow() // account-scoped state belongs to the session being cleared or replaced
  abortAllAskStreams(streams) // askCancel is auth-gated, so a running answer would outlive the sign-out
  reconcileMemoryAccess() // G19: the owner's memory partition ends with the session
  credentialLifecycle.onSessionCleared() // G20: the inventory's sign-out cleanup, on every way a session ends
}
setSessionClearedHandler(commandControl.wrapLifecycleListener('auth_session_cleared', revokePrivilegedSurface))

// How much of the window must stay visibly reachable on some display while it's being dragged — enough
// to grab it back, not the whole thing. Below this it's treated as flung off-screen and pulled back in.
let overlayPointerOverAir = false
const moveSizeLatch = createMoveSizeLatch()
const DRAG_VISIBLE_MARGIN = 40

/** Ceiling a window height to a display's work area, keeping the 48px reserve. Lives here rather than
 *  inside resizeTo because the ceiling has to be re-applied every time the overlay lands on a DIFFERENT
 *  display — while the rest of resizeTo (width, recenter, lastBarHeight) must NOT run on those paths.
 *  Thin index.ts-local name preserved at every call site (MQA-275); the clamp math itself now lives in
 *  island/geometry.ts so it is unit-tested there without booting Electron. */
function clampHeight(height: number, areaHeight: number): number {
  return islandClampHeight(height, areaHeight, BAR_MIN_HEIGHT)
}

/** True if, positioned at (x, y), at least DRAG_VISIBLE_MARGIN px of the window overlaps the work area
 *  of at least one CONNECTED display — checked against the union of every display (getAllDisplays()),
 *  not just whichever one the window started the drag on. Math lives in island/geometry.ts. */
function isReachable(x: number, y: number, width: number, height: number): boolean {
  return islandIsReachable(
    x,
    y,
    width,
    height,
    screen.getAllDisplays().map((d) => d.workArea),
    DRAG_VISIBLE_MARGIN
  )
}

/** Re-apply the work-area height ceiling when a move lands the window on a DIFFERENT display than it
 *  left. Every setBounds on the move/reanchor paths spreads the old bounds, so a window grown to fit a
 *  4K panel keeps that height when it is dragged onto a 1080p monitor — hanging a thousand pixels below
 *  the bottom edge, where resizable:false leaves the user no way to fix it. Height only: x/y stay the
 *  caller's, except that y is re-checked, because the caller validated it against the OLD (taller)
 *  height and a shorter window can lose the overlap that made that position reachable. Math lives in
 *  island/geometry.ts; this wrapper resolves the live `screen.getDisplayMatching` display. */
function refitToDisplay(next: Electron.Rectangle, fromDisplayId: number): Electron.Rectangle {
  const { id, workArea } = screen.getDisplayMatching(next)
  return islandRefitToDisplay(next, id, workArea, fromDisplayId, BAR_MIN_HEIGHT, DRAG_VISIBLE_MARGIN)
}

const orbDrag = createOrbDrag({
  window: () => win,
  enabled: () => circleRestActive(isMinimized(), liveOverlayLayout(), getSettings().overlayOrbStyle),
  workAreas: () => screen.getAllDisplays().map((d) => d.workArea),
  onSettled: (b) => userAnchor.set(b.y, screen.getDisplayMatching(b).id)
})

function moveBy(dx: number, dy: number): void {
  // Exclusive onboarding owns the display. Click-hold / scroll-nudge must not drag it off-screen.
  if (onboardingExclusiveLive()) return
  // Self-heal a null win (e.g. a one-time createWindow() throw during boot) — mirrors sendHotkey/
  // toggleVisible so scroll/move hotkeys recover instead of staying permanently dead for the process life.
  const w = ensureWindow()
  if (!w) return
  const b = moveSizeLatch.hold(w.getBounds())
  // Right edge is a vertical-only sidecar. Keeping ownership on its current display avoids a
  // misleading cross-display drag while preserving a stable per-display anchor A, which every rect follows.
  const display = screen.getDisplayMatching(b)
  if (!settingsSurfaceOpen() && resolvedOverlayPlacementForDisplay(display) === 'right-edge') {
    if (dy !== 0) rightEdgeAnchors.drag(display, rightEdgeAnchors.y(display) + dy)
    applyRightEdgeBounds(islandResting() ? 'rest' : 'open', display)
    return
  }
  // Top-center Hide/Island stays anchored under the notch; a drag would move its park position (M2-0431).
  if (!settingsSurfaceOpen() && overlayUsesHover(liveOverlayLayout())) return
  const next = resolveDragBounds({
    from: b,
    dx,
    dy,
    circle: orbDrag.enabled(),
    edgeMargin: DRAG_VISIBLE_MARGIN,
    screen,
    isReachable,
    refit: (r) => refitToDisplay(r, display.id)
  })
  userAnchor.set(next.y, screen.getDisplayMatching(next).id) // a deliberate move re-arms the anchor resizeTo slides against
  w.setBounds(next)
  if (orbDrag.enabled()) orbDrag.moved()
}

/**
 * Keep the overlay reachable across display changes and converge it on its desired state after resume, unlock
 * and Spaces transitions (G17: bounded passes, features/overlay-state). App-scoped; never removed.
 */
function registerScreenListeners(): void {
  overlayReconciler.start()
}

/** What the reconciler leaves to the app: onboarding, a parked rest (its park rect is kept) and the right-edge sidecar. */
function reanchorOverlayWindow(): void {
  // D10-12: `win` stays non-null (but destroyed) between recreateOverlayWindow()'s destroy() and its closed event.
  if (!win || win.isDestroyed()) return
  if (onboardingExclusiveLive()) {
    applyExclusiveOnboardingStage(win, displayTarget.displayFor(win.getBounds()))
    return
  }
  const display = followDisplayTarget(win)
  const layout = liveOverlayLayout()
  const placement = resolvedOverlayPlacementForDisplay(display)
  const park = parkedHoverReanchor(layout, islandResting(), getDisplayMetrics(display), ISLAND_TOP_MARGIN, placement)
  if (!park) {
    if (!settingsSurfaceOpen() && placement === 'right-edge') applyRightEdgeBounds('open', display)
    return
  }
  overlayCursorWatchHovering = false
  if (placement !== 'right-edge') {
    parkOverlayAfterHideSpring()
    return
  }
  // The rest at the stored anchor, from the authority; honors a right edge shared with a new display.
  applyOverlaySurfaceChrome()
  applyRightEdgeBounds('rest', display, layout)
  applyHideClickThrough()
}

const overlayReconciler = createOverlayReconciler({
  window: () => (win && !win.isDestroyed() ? win : null),
  displays: () => screen.getAllDisplays(),
  live: () => ({
    layout: liveOverlayLayout(),
    parked: islandResting(),
    contentProtection: contentProtectionOn(),
    clickThrough: overlayClickThrough(),
    clickThroughForward: overlayClickThroughForward(),
    exclusive: onboardingExclusiveLive(),
    delegateBounds:
      !win ||
      onboardingExclusiveLive() ||
      (islandResting() && overlayUsesHover(liveOverlayLayout())) ||
      (!settingsSurfaceOpen() &&
        resolvedOverlayPlacementForDisplay(screen.getDisplayMatching(win.getBounds())) === 'right-edge')
  }),
  delegateReanchor: reanchorOverlayWindow,
  assertAlwaysOnTop: () => win && applyOverlayAlwaysOnTop(win),
  topEdgePosition: (width, height, display) =>
    overlayPositionForDisplay(width, height, liveOverlayLayout(), display, ISLAND_TOP_MARGIN),
  barMinHeight: BAR_MIN_HEIGHT,
  target: displayTarget,
  powerMonitor,
  screen,
  onError: (where, error) => mainLog.warn(`[overlay-reconcile] ${where}`, error)
})

/** The show/hide toggle (hotkey, tray, the page's toggle). reveal() logs its reveal; this logs its park or hide. */
function toggleVisible(reason: Extract<RevealReason, 'hotkey' | 'tray'> = 'hotkey'): void {
  toggleOverlayVisibility(reason)
  noteOverlay('toggle')
}

function toggleOverlayVisibility(reason: Extract<RevealReason, 'hotkey' | 'tray'>): void {
  // ensureWindow() silently CREATES a new window when `win` is null/destroyed (e.g. after a boot-time
  // createWindow() failure) — and a freshly created window starts visible. Without this check, the
  // isVisible() branch below would immediately re-hide the just-recovered window, so the first Ctrl+\
  // after such a failure looked like a no-op and the user had to press it twice.
  const hadNoWindow = !win || win.isDestroyed()
  const w = ensureWindow()
  if (!w) return
  // The tray click that sent this toggle blurred the window first, and that blur already parked the Reader.
  if (islandResting() && rightEdgeSession.toggleAbsorbedByBlur(reason, performance.now())) return
  if (!hadNoWindow && w.isVisible() && !islandResting()) {
    // A hidden right-edge window reopens from the band on the next dwell. Park it instead: the forced park
    // latches until the pointer leaves the band. An IME composition refuses it and the window stays.
    const rightEdge = resolvedOverlayPlacementForDisplay(screen.getDisplayMatching(w.getBounds())) === 'right-edge'
    if (overlayUsesHover(liveOverlayLayout()) && rightEdge && parkOverlayAfterHideSpring(true))
      return startOverlayCursorWatch()
    if (overlayUsesHover(liveOverlayLayout()) && rightEdge && !rightEdgeSession.parkAllowed('explicit')) return
    w.hide()
    // Tray Hide is not the rest sensor. Keep the top-edge watch armed so
    // mouse-at-top can showInactive without hunting Show Métis.
    if (overlayUsesHover(liveOverlayLayout())) startOverlayCursorWatch()
  } else {
    // Revealing via the show/hide hotkey always opens the ask input right after — the same deliberate,
    // user-initiated focus grab as sendHotkey('ask'). See showForAsk's doc comment. A Reader that was open
    // at the park is restored instead, at its scroll position: it has no ask input to open.
    const restoresReader = rightEdgeSession.readerPending()
    reveal(reason, { focus: true })
    if (!restoresReader) w.webContents.send(IPC.hotkey, 'ask')
  }
}

const shortcutActions: Record<string, () => void> = {
  ask: () => sendHotkey('ask'),
  hide: () => toggleVisible('hotkey'),
  reset: () => sendHotkey('reset'),
  'toggle-listen': () => sendHotkey('toggle-listen'),
  'metis-command': () => sendHotkey('metis-command'),
  capture: () => sendHotkey('capture'),
  factcheck: () => sendHotkey('factcheck'),
  whatnext: () => sendHotkey('whatnext'),
  explain: () => sendHotkey('explain'),
  summarize: () => sendHotkey('summarize'),
  'spotlight-ref': () => sendHotkey('spotlight-ref'),
  // 'settings' is in HOTKEY_ACTIONS (shared/ipc.ts) so Settings → Shortcuts renders a bindable "Open
  // settings" row, and the renderer already handles the hotkey action (App.tsx) — this entry was the one
  // missing piece: without it registerShortcuts() never registered the combo the row recorded, so it was
  // a silent no-op with no failure banner either. The tray's own Settings item already sends this same
  // 'settings' hotkey (sendHotkey('settings') above), so this mirrors that.
  settings: () => sendHotkey('settings'),
  home: () => openHome('shortcut'), // G51: Home opens beside the overlay; the overlay itself is left as it is
  'scroll-up': () => moveBy(0, -60),
  'scroll-down': () => moveBy(0, 60),
  'scroll-left': () => moveBy(-60, 0),
  'scroll-right': () => moveBy(60, 0)
}

// Reserved macOS escape hatch. This intentionally stays outside Settings' configurable shortcuts:
// it must keep its meaning even if a user imports or edits shortcut settings. It asks for a graceful
// app quit first, so `before-quit` below keeps its bounded transcript flush. If Electron's main process
// itself is unresponsive, macOS's native Option+Command+Escape remains the recovery path.
const EMERGENCY_FORCE_QUIT_ACCELERATOR = 'Command+Control+Escape'

// Only the hosted, unpackaged QA smoke passes this fixed switch. The observer writes closed enum tokens only.
const quitTrace = createQuitTrace(!app.isPackaged && app.commandLine.hasSwitch('metis-qa-quit-trace'), (line) => {
  process.stdout.write(`${line}\n`)
})

// Every child process this app spawns that the OS does not end with it, in teardown order: the producers of
// local-model work (screen pre-analysis, which owns the foreground watcher, import decodes, and the ASR/
// speaker-embedding utilityProcess hosts they use) before the runtimes they feed. The packaged smoke
// (M2-0231) caught these utilityProcess hosts surviving quit on Windows, so each gets its own explicit,
// signal-only kill here rather than trusting Electron to end them on its own.
const stopAllSidecars = createStopAll(
  [
    { name: 'screen-preprocess', stop: () => screenPreprocess.stop() },
    { name: 'import-decoders', stop: () => ffmpegDecoders.forEach((decoder) => decoder.cancel()) },
    { name: 'whisper-import-host', stop: () => void stopWhisperHost().catch(() => undefined) },
    { name: 'parakeet-host', stop: () => killParakeetHostForQuit() },
    { name: 'speaker-embedding-host', stop: () => killSpeakerEmbeddingHostForQuit() },
    { name: 'voice-chord', stop: () => voiceActions?.dispose() },
    { name: 'command-confirm', stop: () => commandConfirm.dispose() },
    { name: 'local-runtime', stop: () => localRuntime.stop() },
    { name: 'fm-runtime', stop: () => fmRuntime.stop() }
  ],
  (name, error) => mainLog.warn(`[stop-all] ${name} failed to stop`, error)
)

const { forceQuit: forceQuitMétis, exitAndRelaunch } = installExitPaths(app, {
  stopAll: () => {
    quitTrace.mark('WILL_QUIT_STOPALL_ENTER')
    try {
      stopAllSidecars()
    } finally {
      quitTrace.mark('WILL_QUIT_STOPALL_EXIT')
    }
  },
  closeBootWatch: () => {
    setBootPowerSaveBlock(false)
    endBootWatch(app.getPath('userData'))
  },
  warn: (...args) => mainLog.warn(...args)
})

const { onFatal } = createFatalHandler({
  quitTrace,
  platform: process.platform,
  isOrphanScreenSourcesRejection,
  persistCrash,
  warnCaptureRefusal: () =>
    mainLog.warn('[capture] desktopCapturer rejected a screen-source request (Screen Recording not in effect)'),
  showMessageBox: (options) => (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)),
  exitAndRelaunch
})

function registerEmergencyForceQuitShortcut(): boolean {
  if (process.platform !== 'darwin') return false
  try {
    const registered = globalShortcut.register(EMERGENCY_FORCE_QUIT_ACCELERATOR, forceQuitMétis)
    if (!registered)
      mainLog.warn(`[shortcuts] failed to register emergency force quit: ${EMERGENCY_FORCE_QUIT_ACCELERATOR}`)
    return registered
  } catch (e) {
    mainLog.warn(`[shortcuts] invalid emergency force-quit accelerator: ${EMERGENCY_FORCE_QUIT_ACCELERATOR}`, e)
    return false
  }
}

function resolveShortcut(action: HotkeyAction, user: Record<string, string>): string {
  return user[action] ?? DEFAULT_SHORTCUTS[action] ?? ''
}

// Populated by registerShortcuts() and read by IPC.shortcutFailures — a register() failure (another
// app already holds the combo, or an OS-reserved one like Windows' Ctrl+Alt+Arrow display-rotation
// hotkey) previously only reached mainLog, which end users never see. Reset on every re-register so a
// later successful bind clears the stale entry instead of leaving a permanent false warning.
let shortcutFailures: ShortcutFailure[] = []

function registerShortcuts(): void {
  globalShortcut.unregisterAll()
  shortcutFailures = []
  const user = getSettings().shortcuts ?? {}
  // Electron's globalShortcut.register() returns true (success) even when the accelerator is already
  // claimed by a PREVIOUS action in this same loop — it just silently replaces that action's callback,
  // which is not a register() failure and so would never reach shortcutFailures below. Track claimed
  // accelerators ourselves so the second action loses deterministically and visibly instead.
  const claimedBy = new Map<string, string>()
  if (registerEmergencyForceQuitShortcut()) {
    claimedBy.set(shortcutClaimKey(EMERGENCY_FORCE_QUIT_ACCELERATOR), 'emergency-force-quit')
  }
  for (const [action, fn] of Object.entries(shortcutActions)) {
    const accel = resolveShortcut(action as HotkeyAction, user)
    if (!accel) continue
    // settings.json is user-editable and ipc's `shortcuts` field accepts any string, so what lands here is
    // untrusted. A navigation key bound globally (MQA-184: the recorder used to commit 'Shift+Tab') takes
    // that key away from every app for as long as Metis runs, and a bare key would fire on ordinary typing.
    // Refuse it here rather than at the recorder alone, and report it so the Settings banner offers a rebind.
    if (!isSafeAccelerator(accel)) {
      mainLog.warn(`[shortcuts] unsafe accelerator for ${action}: ${accel}`)
      shortcutFailures.push({ action, accel })
      continue
    }
    const claimKey = shortcutClaimKey(accel)
    const dupeOf = claimedBy.get(claimKey)
    if (dupeOf) {
      mainLog.warn(`[shortcuts] duplicate accelerator for ${action}: ${accel} (already bound to ${dupeOf})`)
      shortcutFailures.push({ action, accel })
      continue
    }
    try {
      const ok = globalShortcut.register(accel, fn)
      if (!ok) {
        mainLog.warn(`[shortcuts] failed to register ${action}: ${accel}`)
        shortcutFailures.push({ action, accel })
      } else {
        claimedBy.set(claimKey, action)
      }
    } catch (e) {
      mainLog.warn(`[shortcuts] invalid accelerator for ${action}: ${accel}`, e)
      shortcutFailures.push({ action, accel })
    }
  }
  // D10-5: tell the overlay, so a dead hotkey is a toast and not a surprise found later in Settings. Boot may
  // register before the overlay exists; the toast hook pulls IPC.shortcutFailures on mount for that case.
  if (win && !win.isDestroyed()) win.webContents.send(IPC.shortcutFailuresChanged, shortcutFailures)
}

let notifTimer: ReturnType<typeof setInterval> | null = null

// Long-lived background intervals (Dust token refresh, license heartbeat, brain reconcile, retention sweep) do
// network/DNS or disk work; one firing during teardown can SIGTRAP, so will-quit cancels them ALL from here.
const backgroundTimers: Array<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>> = []
const trackTimer = <T extends ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>>(t: T): T => {
  backgroundTimers.push(t)
  return t
}

/** Meeting notifier: a 30 s poll (calendar/meeting-alert.ts) for the 60 s alert and the auto record start. */
function startMeetingNotifier(): void {
  if (notifTimer) return
  const tick = createMeetingAlert({
    now: Date.now,
    enabled: () => !!getSettings().meetingNotifications && Notification.isSupported(),
    requireAuth,
    authGeneration: authSessionGeneration,
    denyIfLimited: () => denyIfLimited('graph-calendar'),
    timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    fetchToday: calendarToday,
    notify: (title, body) => {
      try {
        showQuietNotification({ title, body, onClick: () => reveal('notification-click', { focus: false }) })
      } catch {
        /* notifications may be blocked by the OS */
      }
    },
    autoStartEnabled: meetingAutoStart.enabled,
    onEventStart: meetingAutoStart.onEventStart,
    warn: (message, error) => mainLog.warn(message, error)
  })
  notifTimer = setInterval(() => {
    tick().catch((e) => mainLog.warn('[meeting-notifier] tick failed:', e instanceof Error ? e.message : String(e)))
  }, 30_000)
  if (typeof notifTimer.unref === 'function') notifTimer.unref()
}

/** Builds the tray context menu template, reading shortcuts fresh from settings each call so the
 *  accelerator labels never go stale — see rebuildTrayMenu(). */
function buildTrayMenu(): Menu {
  const listeningActive = isMeetingListening()
  const user = getSettings().shortcuts ?? {}
  const label = (base: string, action: HotkeyAction): string => {
    const k = formatTrayAccelerator(resolveShortcut(action, user), process.platform)
    return k ? `${base}  (${k})` : base
  }
  return Menu.buildFromTemplate([
    { label: label('Show / Hide', 'hide'), click: () => toggleVisible('tray') },
    // sendHotkey() already reveals the window itself (non-activating — see showForAsk's doc comment)
    // when it isn't visible, so no separate show call is needed (or wanted) here.
    {
      label: traySettingsLabel(process.platform),
      // Shown as the platform's Settings shortcut; the overlay itself handles Command-Comma while it has focus.
      // Linux puts the same words in the label. A menu accelerator there asks GTK for a group this window does not have.
      accelerator: traySettingsAccelerator(process.platform),
      registerAccelerator: false,
      click: () => {
        sendHotkey('settings')
      }
    },
    { label: label(trayListenBase(listeningActive), 'toggle-listen'), click: () => sendHotkey('toggle-listen') },
    {
      label: "Today's agenda",
      click: () => {
        sendHotkey('agenda')
      }
    },
    { label: label('New', 'reset'), click: () => sendHotkey('reset') },
    { label: label('Open Home', 'home'), click: () => openHome('tray') },
    { type: 'separator' },
    {
      label: 'Copy diagnostics summary',
      click: () =>
        void copyDiagnosticsSummary({
          auditTrailPath: auditLogPath(),
          identity: diagnosticsIdentity(),
          writeText: (text) => clipboard.writeText(text)
        })
    },
    {
      label: 'Restart Métis window',
      enabled: !captureActiveForWindowRestart(),
      click: restartMetisWindow
    },
    { type: 'separator' },
    {
      label: 'Force Quit Métis',
      accelerator: process.platform === 'darwin' ? EMERGENCY_FORCE_QUIT_ACCELERATOR : undefined,
      click: forceQuitMétis
    },
    { label: 'Quit Métis', click: () => app.quit() }
  ])
}

const startTrayBuild = createSingleFlight()
function createTray(): void {
  // FITO-185-AB: idempotent, same contract as createWindow. The exclusive-onboarding hoist runs createTray before the
  // boot awaits and boot's own runStep('createTray') runs it again — without this the second call adds a duplicate
  // menu-bar item and orphans the first Tray. A build still in flight counts as created (startTrayBuild ignores it).
  if (tray && !tray.isDestroyed()) return
  const iconPaths = trayIconPaths(app.isPackaged ? process.resourcesPath : join(__dirname, '../../build'))
  startTrayBuild(() =>
    buildTrayInStages<Electron.NativeImage, Menu>({
      loadIcon: (time) => loadPresizedTrayIcon(nativeImage, iconPaths, process.platform, time),
      create: (img) => {
        tray = new Tray(img)
      },
      decorate(img) {
        if (!tray) return
        const emptyIcon = img.isEmpty()
        // FITO-185-F: darwin always gets a title (a title-less LSUIElement item gave kAXErrorCannotComplete).
        if (process.platform === 'darwin') tray.setTitle(' ◉ Métis')
        tray.setToolTip('Métis')
        // Menu-bar / tray logo click is the Settings entry Tony uses. applySettingsSurface runs inside sendHotkey.
        tray.on('click', () => sendHotkey('settings'))
        auditLog('tray.created', { emptyIcon })
      },
      buildMenu: buildTrayMenu,
      attachMenu: (menu) => tray?.setContextMenu(menu),
      time: (label, fn) => timeBootStage(observability, label, fn),
      fail: (e) => auditLog('tray.failed', { message: e instanceof Error ? e.message : String(e) })
    })
  )
}

/** Rebuild the tray's context menu after a shortcut rebind. createTray() only builds the menu once at
 *  boot (accelerator strings baked in from settings read at that moment); without this, the tray keeps
 *  showing stale accelerators for the rest of the process life after settingsSet's registerShortcuts()
 *  re-registers the new bindings. No-op if the tray was never created (optional feature). */
function rebuildTrayMenu(): void {
  if (!tray) return
  try {
    tray.setContextMenu(buildTrayMenu())
  } catch {
    /* tray optional */
  }
}

// macOS App Nap (and equivalent OS-level suspension elsewhere) can throttle a minimized/occluded window's
// process the same way it throttles any backgrounded app — independent of Electron's own
// `backgroundThrottling` flag, which only covers Blink's internal timer/rAF throttling. If the renderer's
// transcription worker gets deprioritized mid-meeting, the audio queue backs up and oldest windows are
// silently dropped (see MAX_QUEUE in listen.ts), which reads as "the transcript stopped." Holding a
// power-save blocker for the duration of a meeting keeps the process at normal priority regardless of
// window visibility. Module-level id: only one meeting can be active at a time.
let recordingPowerSaveBlockerId: number | null = null
// FITO-185-B: hold prevent-app-suspension from beginBootWatch until endBootWatch so the 15s MQA-175 clear (and
// exclusive hidden-window first paint) is not deferred by App Nap. Separate id from the meeting blocker.
let bootPowerSaveBlockerId: number | null = null
function setBootPowerSaveBlock(on: boolean): void {
  if (on) {
    if (bootPowerSaveBlockerId === null || !powerSaveBlocker.isStarted(bootPowerSaveBlockerId)) {
      bootPowerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension')
    }
  } else if (bootPowerSaveBlockerId !== null) {
    if (powerSaveBlocker.isStarted(bootPowerSaveBlockerId)) powerSaveBlocker.stop(bootPowerSaveBlockerId)
    bootPowerSaveBlockerId = null
  }
}
// Guards the before-quit meeting-flush handler below from re-entering when it re-issues app.quit()
// itself, and lets the IPC.windowQuit handler (whose caller, App.tsx's quitApp(), already AWAITS a
// flush before invoking it) skip the redundant flush-and-wait entirely.
let quitFlushDone = false
function markQuitFlushDone(): void {
  quitFlushDone = true
}
function setRecordingPowerSaveBlock(on: boolean): void {
  if (on) {
    if (recordingPowerSaveBlockerId === null || !powerSaveBlocker.isStarted(recordingPowerSaveBlockerId)) {
      recordingPowerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension')
    }
  } else if (recordingPowerSaveBlockerId !== null) {
    if (powerSaveBlocker.isStarted(recordingPowerSaveBlockerId)) powerSaveBlocker.stop(recordingPowerSaveBlockerId)
    recordingPowerSaveBlockerId = null
  }
}

/** Updates the tray/menubar to reflect whether recording is active. */
function setTrayRecording(on: boolean): void {
  if (!tray) return
  if (on) {
    tray.setToolTip('🔴 Métis — Recording')
    if (process.platform === 'darwin') tray.setTitle(' 🔴 Métis')
  } else {
    tray.setToolTip('Métis')
    if (process.platform === 'darwin') tray.setTitle(' ◉ Métis')
  }
  rebuildTrayMenu()
}

/**
 * Speaker Intelligence: best-effort names from the same meeting's Teams transcript. A miss reports
 * `pending` and retries later. A failure, including `named: 0`, never touches the saved file.
 */
async function backfillSpeakerNames(
  file: string,
  snapshot?: SpeakerEnrollmentSnapshot
): Promise<{ ok: boolean; named?: number; error?: string; pending?: boolean }> {
  try {
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const settings = getSettings()
    const safeName = safeMeetingBasename(file)
    if (!safeName) return { ok: false, error: 'Invalid meeting file name.' }
    const read = await recallRead(safeName)
    if (!read.ok || !read.lines) return { ok: false, error: read.error || 'Meeting file not found.' }
    if (!read.startedAt) return { ok: false, error: 'This meeting has no recorded start time.' }

    const endedAt = read.lines.length ? read.lines[read.lines.length - 1].t : read.startedAt
    const fetched = await fetchTeamsTranscriptForMeeting({ startedAt: read.startedAt, endedAt })
    // No Teams transcript yet (it takes minutes after the meeting): quiet, and the save paths retry later.
    if (!fetched) return { ok: true, named: 0, pending: true }

    const operatorName = authStatus().name
    const { lines, named } = applySpeakerNames(read.lines, fetched.entries, { operatorName })
    if (named === 0) return { ok: true, named: 0 }

    const clusterNamePairs = clusterNamePairsFromAlignment(read.lines, lines)
    const result = await updateMeetingTranscript(settings, safeName, lines)
    if (!result.ok) return { ok: false, error: result.error }

    // Enrollment needs the one-shot snapshot from this exact closed+saved live owner, and only once the renamed
    // transcript is durable. Manual/no-token backfill may improve text names but never persists a voiceprint.
    if (snapshot && clusterNamePairs.length && speakerIdProcessingEnabled()) {
      try {
        const enrolled = getSpeakerId().enrollFromSnapshot(snapshot, clusterNamePairs)
        if (enrolled) auditLog('speaker.auto_enrolled', { enrolled })
      } catch (error) {
        warnSpeakerFailure('auto-enroll failed', error)
      }
    }

    auditLog('transcript.speakers_backfilled', { named })
    // Re-run extraction now that the transcript names real speakers (shared/brain.ts attributes commitments by name).
    await enqueueIngest(join(resolveMeetingsFolder(settings), safeName), { force: true, reingest: true })
    return { ok: true, named }
  } catch (e) {
    mainLog.warn('[speaker-backfill] failed:', e instanceof Error ? e.message : String(e))
    return { ok: false, error: 'Could not backfill speaker names.' }
  } finally {
    // enrollFromSnapshot is one-shot. An empty attempt consumes it on every early return/failure and is
    // harmless after a successful enrollment already consumed the capability.
    if (snapshot) {
      try {
        speakerIdInstance?.enrollFromSnapshot(snapshot, [])
      } catch (error) {
        warnSpeakerFailure('snapshot cleanup failed', error)
      }
    }
  }
}

/** Snapshot of the getSettings()-derived values that drive live side effects OUTSIDE settingsSet (window
 *  content protection, global shortcuts, tray labels). getSettings() already refreshes live from
 *  managed-config.json via its own mtime cache (store.ts), but nothing re-ran those side effects when only
 *  the managed file changed — an admin edit never reached the running window until an unrelated
 *  settingsSet call or a restart. Compared on every settingsGet (see below) so it does. */
function managedEffectsSnapshot(): string {
  const s = getSettings()
  return JSON.stringify({ contentProtection: s.contentProtection, shortcuts: s.shortcuts })
}

/** Best-effort, idempotent cleanup: delete any lingering CLEARTEXT knowledge-graph artifacts whenever
 *  at-rest encryption is effectively ON. Exists because a managed-config/admin `encryptTranscripts:true`
 *  never goes through settingsSet (it's picked up live by getSettings()'s mtime cache, and a locked key
 *  is dropped from every settingsSet patch besides), so the settingsSet-time purge below never fires for
 *  it — graph.json/graph.html/graphify-out would otherwise linger forever, undeletable in-app, defeating
 *  the org encryption guarantee. Safe to call on every settingsGet poll and at boot: purgeGraphArtifacts()
 *  is three existsSync calls once the artifacts are gone, and it reports whether it actually removed
 *  anything — which is what keeps the audit line from being written on every poll forever. */
function purgeGraphIfEncryptedAndStale(reason: string): void {
  if (getSettings().encryptTranscripts && purgeGraphArtifacts()) auditLog('graph.purged', { reason })
}
let lastAppliedManagedSnapshot: string | null = null

let applyOperatorCrmRetries: (ids: string[]) => Promise<void> = async () => {}

function notifySettingsChanged(): void {
  void speechDesktop?.refresh('settings-notification')
  speechPackDesktop?.refresh()
  if (win && !win.isDestroyed()) win.webContents.send(IPC.settingsChanged)
}

function operatorRuntimeHooks() {
  return {
    onCrmRetry: (ids: string[]) => applyOperatorCrmRetries(ids),
    onReadinessChanged: notifySettingsChanged,
    beforeHeartbeat: () => enrollmentTick('heartbeat'),
    afterHeartbeat: enrollmentAfterHeartbeat,
    beforePolicyRefresh: async () => {
      await speechDesktop?.refresh('policy-refresh')
    }
  }
}

/** FITO-185-AB: set once registerIpc has installed its handlers, so the exclusive-onboarding
 *  hoist and boot's own runStep('registerIpc') can both call it. ipcMain.handle throws on a
 *  duplicate channel, which would abort the rest of the second registration mid-way. */
let ipcRegistered = false

function registerIpc(): void {
  if (ipcRegistered) return
  ipcRegistered = true
  bindMeetingPhaseSideEffects()
  const owners = createOwnerSessionWiring({
    ipcMain,
    assertMainWindow,
    currentInputSessionContext,
    privateView: privateViewOn,
    translationProviderDeps: transcriptProviderDeps,
    listening: () => isMeetingListening()
  })
  contextGrants = composeContextGrants({
    ipcMain,
    assertMainWindow,
    requireAuth,
    screenObservation,
    readText: screenOcr.read,
    foreground: () => screenPreprocess.foreground(),
    sessionId: () => String(inputSessionAuthority.meetingStartedAt ?? 'idle')
  })
  speechDesktop = startSpeechDesktopBootstrap({
    ipcMain,
    assertMainWindow,
    readListenContext: () => speechCaptureGrants.getAcceptedListenContext(),
    isListening: () => isMeetingListening(),
    grants: speechCaptureGrants,
    platform: process.platform,
    enabled: () => true,
    quitTrace,
    ...speechDesktopBoundaryOptions(owners.speechHooks)
  })
  // --- Settings & permissions ---
  ipcMain.handle(IPC.settingsGet, (e) => {
    assertMainWindow(e)
    const s = publicSettingsWithSpeakerPolicy()
    // Re-apply the live side effects of a managed-config change (content protection / shortcuts / tray)
    // if the relevant values drifted since we last applied them — but only then, so a plain settings poll
    // (this handler runs on every renderer settings fetch) stays a cheap no-op. `null` means "just booted,
    // createWindow/registerShortcuts already applied the current values" — establish the baseline without
    // re-running them.
    const managedSnap = managedEffectsSnapshot()
    if (lastAppliedManagedSnapshot !== null && managedSnap !== lastAppliedManagedSnapshot) {
      win?.setContentProtection(contentProtectionOn())
      syncIntelContentProtection() // keep the dashboard window's Private View in lockstep with the overlay
      syncHomeAfterSettings() // G51: and the Home window's, with its role and quiet cues
      registerShortcuts()
      rebuildTrayMenu()
    }
    lastAppliedManagedSnapshot = managedSnap
    voiceActions?.refresh() // a managed or user change to voice actions applies on the next poll (idempotent)
    conversation.refresh()
    // Close the managed-config gap described above — runs on every poll, not just on detected drift,
    // so it also catches encryption enabled at boot with a stale plaintext graph already on disk.
    purgeGraphIfEncryptedAndStale('encryption-active')
    // Auth is enforced and this caller isn't signed in: don't hard-fail (the renderer needs settings to
    // render the SignInWall itself), but redact PII an unauthenticated renderer/DevTools caller has no
    // business reading — the resume/job-description/notes profile fields and any imported per-mode
    // reference documents (contextDocs), which can contain arbitrary pasted personal/meeting content.
    if (!requireAuth()) {
      const profile = { ...s.profile, resume: '', jobDescription: '', notes: '' }
      return {
        ...s,
        profile,
        profileName: profileNameFromSettings({ profile }),
        contextDocs: {}
      }
    }
    return s
  })
  ipcMain.handle(IPC.dismissFailoverNotice, (e) => {
    assertMainWindow(e)
    dismissLastFailoverNotice()
    return { ok: true as const }
  })
  ipcMain.handle(IPC.permissionsGet, (e) => {
    assertMainWindow(e)
    return getPlatformPermissions()
  })
  // A failed globalShortcut.register() (combo already held by another app, or OS-reserved) previously
  // only reached mainLog — end users never see that. The renderer can poll this after registerShortcuts()
  // runs (boot, and every settings save) to show the user which binding(s) didn't take.
  ipcMain.handle(IPC.shortcutFailures, (e) => {
    assertMainWindow(e)
    return shortcutFailures
  })
  ipcMain.handle(IPC.metisCommandConfirm, async (e, raw: unknown) => {
    assertMainWindow(e)
    const parsed = MetisCommandConfirmationSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, reason: 'invalid_confirmation' }
    return commandControl.confirm({ ...parsed.data, webContentsId: e.sender.id })
  })
  ipcMain.handle(IPC.metisCommandCancel, async (e, raw: unknown) => {
    assertMainWindow(e)
    const parsed = MetisCommandConfirmationSchema.omit({ argsHash: true }).safeParse(raw)
    if (!parsed.success) return { ok: false, reason: 'invalid_confirmation' }
    return commandControl.cancel({ ...parsed.data, webContentsId: e.sender.id })
  })
  // Open the Privacy pane, and the M2-0429 Screen Recording Repair / "It's already on" / Show in Finder.
  registerScreenPermissionIpc(assertMainWindow)
  registerSettingsSystemIpc({
    assertMainWindow,
    requireAuth,
    refreshLoginItem: refreshLoginItemOpenAtLoginCache,
    getQuietMode: () => getSettings().quietMode,
    isInCall: () => inputSessionAuthority.hasMeetingReservation,
    onQuietReleased: (batch) => win?.webContents.send(QUIET_IPC.outputReleased, batch)
  })
  registerRightEdgeIpc(assertMainWindow, rightEdgeSession, currentRightEdgeSurface)
  // OS permission prompts, only from a person's Continue on the row that explains them, never on scene entry
  // (Apple HIG, C26); `kind` limits it to that row's prompt (permissionAskTargets). Screen Recording has no prompt
  // API: a 1px desktopCapturer probe registers the app with TCC and raises it. Accessibility is never requested.
  // Never re-prompts after an explicit Deny (macOS suppresses those); the row's deep link recovers.
  ipcMain.handle(IPC.permissionsRequestUpfront, async (e, kind: unknown) => {
    assertMainWindow(e)
    const ask = permissionAskTargets(kind)
    // Onboarding must never hang forever on an unanswered OS dialog. Race probes ≤2s then fail-open.
    const ONBOARD_ACCESS_FAIL_OPEN_MS = 2_000
    const run = async (): Promise<ReturnType<typeof getPlatformPermissions>> => {
      if (process.platform === 'darwin') {
        if (ask.microphone && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') {
          await systemPreferences.askForMediaAccess('microphone').catch(() => false)
        }
        if (ask.screenRecording && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
          await screenPerm.probeScreenWithHistory()
        }
      }
      if (process.platform === 'win32' && ask.screenRecording) {
        // No prompt: the probe only learns whether capture is blocked while setup can still act on it. Windows
        // mic consent comes from the renderer's getUserMedia (askForMediaAccess is macOS-only).
        await probeScreenCapture()
      }
      // The grant just asked for here is part of the background screen reader's eligibility on macOS
      // (MQA-209), so reconcile at the one moment it can change. Often it won't have yet: macOS applies a
      // fresh Screen Recording grant to the NEXT launch (PermissionsSection offers that relaunch), and the
      // boot reconcile picks it up there. This costs one no-op call to cover the case where it already did.
      refreshScreenPreprocess()
      return getPlatformPermissions()
    }
    return await Promise.race([
      run(),
      new Promise<ReturnType<typeof getPlatformPermissions>>((resolve) =>
        setTimeout(() => {
          try {
            refreshScreenPreprocess()
          } catch {
            /* headless */
          }
          resolve(getPlatformPermissions())
        }, ONBOARD_ACCESS_FAIL_OPEN_MS)
      )
    ])
  })
  // Settings / overlay self-check. First pass: existing OS probe. Second pass: real vision on local or API.
  // Isolated from askStart — the result is never painted as a chat turn and never pushed to a teammate.
  ipcMain.handle(IPC.screenCaptureCheck, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) {
      return { ok: false, pass: 'probe' as const, message: 'Sign in with your Mantu account first.' }
    }
    const parsed = ScreenCaptureCheckPayloadSchema.parse(payload)
    const result = await runScreenCaptureCheck(parsed.pass, {
      probe: probeScreenCapture,
      capture: async () => {
        const shot = await getScreenshot('screen-check')
        return { image: shot.image }
      },
      askVision: askVisionForScreenCheck,
      context: visionCheckContextFromSettings()
    })
    auditLog('capture.check', {
      pass: result.pass,
      ok: result.ok,
      backend: result.backend,
      failedOver: result.failedOver === true
    })
    return result
  })

  // `settings:set` must return before either onboarding transition replaces its BrowserWindow.
  // Destroying the renderer from inside its own invoke handler can cut off the durable-save response.
  // The renderer only sends these one-way events after that response lands.
  ipcMain.on(IPC.onboardingEnter, (e) => {
    if (!isMainWindowSender(e)) return
    // This channel is exposed to the trusted renderer, but it must not be able to force a completed
    // session back into an opaque full-screen constructor swap. A real replay has already persisted
    // onboardingDone:false before it sends this event. Never while recording: the swap would end the capture.
    if (!onboardingExclusiveLive() || recordingPowerSaveBlockerId !== null) return
    // The persisted setting already says onboarding is live, so it cannot identify whether this is a
    // replay from a transparent overlay or a freshly-created opaque onboarding window. The constructor
    // state can: only the former needs a replacement.
    if (!win || win.isDestroyed() || !overlayWindowTransparent) return
    replaceTransparentOverlayWithExclusiveOnboarding()
  })

  ipcMain.on(IPC.onboardingExit, (e, destination: unknown) => {
    if (!isMainWindowSender(e)) return
    if (onboardingExclusiveLive()) return
    if (!win || win.isDestroyed()) return
    clearCompletedOnboardingExitFallback(win)
    postOnboardingDestination = destination === 'settings' ? 'settings' : 'answer'
    exitExclusiveOnboardingStage()
  })

  ipcMain.handle(IPC.settingsSet, async (e, patch) => {
    assertMainWindow(e)
    assertBrokerSpeechSettingsPatch(patch)
    // Trust boundary is main, not the renderer's SignInWall — block the mutation for an unauthenticated
    // caller (DevTools/compromised renderer) when auth is enforced. Return the current (unchanged)
    // settings so the shape matches the normal success return exactly; nothing is persisted.
    //
    // Two narrow exceptions, both decided in main. Neither one signs the seat in.
    //
    // A seat already stored as microsoftAuth=skipped has no Microsoft session, so requireAuth()
    // stays false. Dropping the Ready finish write leaves onboardingDone false and the renderer reports
    // that setup was not saved. Only those finish keys are copied. microsoftAuth, profile, and every
    // other field stay refused. The ship Sign-to-Metis screen has no Skip control that creates this state.
    //
    // MQA-066: the other exception is the one that makes the wall escapable. When enforcement
    // is on but nothing supplies a tenant, the wall's own message tells the user to enter the Entra IDs in
    // Settings → Calendar — and this line is what made typing them there silently not persist, leaving
    // the machine unusable with no in-app recovery. ssoBootstrapAllowed() re-checks every gate (no session,
    // enforcement on, NOTHING resolving a config, and never once sticky-configured), and the patch is
    // narrowed here to exactly the three self-serve azure fields, so no other privileged setting rides
    // along. env / machine-wide managed-config still outrank these in readConfig(), so an org deployment
    // cannot be loosened through this — it can only fill a vacuum.
    if (!requireAuth()) {
      const completion = skippedSeatOnboardingCompletionPatch(getSettings().microsoftAuth, patch)
      if (completion.ok) {
        setSettings(completion.patch)
        auditLog('settings.changed', { keys: Object.keys(completion.patch), reason: 'skipped_onboarding_completion' })
        return publicSettings()
      }
      if (!ssoBootstrapAllowed()) return publicSettings()
      const bootstrap: Partial<Record<'azureClientId' | 'azureTenantId' | 'azureAllowedDomain', string>> = {}
      for (const k of ['azureClientId', 'azureTenantId', 'azureAllowedDomain'] as const) {
        const v = (patch as Record<string, unknown> | null | undefined)?.[k]
        if (typeof v === 'string') bootstrap[k] = v
      }
      if (Object.keys(bootstrap).length === 0) return publicSettings()
      setSettings(bootstrap)
      auditLog('settings.changed', { keys: Object.keys(bootstrap), reason: 'sso_bootstrap' })
      return publicSettings()
    }
    const p = patch ?? {}
    // License STATE is server-authoritative: only main's activateLicense/heartbeat (license.ts) may
    // write it. Without this strip, any renderer code could self-issue an unlimited license with a
    // plain settings patch ({licenseValid:true, licenseSeatCap:999999}) and defeat the gate once it's
    // wired. licenseGateEnabled stays writable (user input); licenseServerUrl is refused by applySettingsSetGuards.
    // licenseLease (MQA-282) and trialStartedAt (MQA-281) are the same class of field: only
    // activateLicense/heartbeat may set the former, only noteQualifyingUse the latter — a renderer patch
    // must not be able to self-issue a signed-looking lease string or grant itself a fresh trial.
    for (const k of [
      'licenseKey',
      'licenseCompanyName',
      'licenseSeatCap',
      'licenseExpiresAt',
      'licenseValid',
      'licenseLastValidatedAt',
      'licenseLease',
      'trialStartedAt'
    ]) {
      if (k in p) delete (p as Record<string, unknown>)[k]
    }
    // MCP connection STATE is main-owned for the same reason. IPC.mcpPush deliberately reads the endpoint
    // from saved settings rather than the payload so "a compromised renderer can't redirect the push to an
    // attacker-controlled MCP endpoint" (see that handler's own comment) — but a generic settings patch
    // could rewrite mcpConnections[].endpointUrl and defeat exactly that pin, sending the stored bearer
    // token (a BidStack/Plane key, or a ClickUp OAuth access token) to any host that passes the SSRF
    // guard. Every legitimate write already happens in main, inside a handler that re-verifies the
    // connection first: mcpSaveConnection, mcpClickupConnect and mcpDisconnect. The renderer's own
    // patch({ mcpConnections }) calls are redundant echoes of what main just persisted, and state.ts's
    // patch() re-seeds React state from this handler's return value, so dropping the key here costs the
    // UI nothing. clickupClientId is main-owned too (written only by the DCR step), and so is the M2-0429
    // Screen Recording history (permissionState): a renderer patch must not fake it to steer the diagnosis.
    for (const k of ['mcpConnections', 'clickupClientId', 'planeClientId', 'permissionState']) {
      if (k in p) delete (p as Record<string, unknown>)[k]
    }
    // Operator entitlement state (PLAN.md P2.2b #2): only a successful heartbeat
    // (operator-entitlements-state.ts) may write these — a renderer patch must not self-grant a gated
    // feature. The license token/jti/last4/exp are main-owned for the same reason mcpConnections is
    // above: only IPC.operatorLicenseActivate's own parse may set them.
    for (const k of [
      'operatorTier',
      'operatorEntitlements',
      'operatorIntegrationsVersion',
      'operatorEntitlementsAt',
      'operatorLicenseToken',
      'operatorLicenseJti',
      'operatorLicenseLast4',
      'operatorLicenseExpiresAt',
      'operatorReportingToken',
      'operatorReportingJti',
      'operatorReportingLast4',
      'operatorReportingExpiresAt',
      'operatorLicenseOrigin',
      'operatorEnrollState',
      'operatorEnrollCheckedAt'
    ]) {
      if (k in p) delete (p as Record<string, unknown>)[k]
    }
    const cur = getSettings()
    const wasEncrypted = cur.encryptTranscripts
    // Task MI-5 consent gate: turning publishBrainPages ON while transcripts stay encrypted writes
    // readable meeting intelligence outside the encryption boundary — require an explicit, unmissable
    // confirmation before it takes effect, the same native-dialog-before-mutation pattern recallDelete
    // uses ("Confirmed with a native, unmissable modal BEFORE deleting"). Declining silently drops just
    // that one key from the patch; every other setting in the same patch still saves normally.
    const willEncrypt = 'encryptTranscripts' in p ? !!p.encryptTranscripts : wasEncrypted
    let publishConsentAsked = false
    if ('publishBrainPages' in p && p.publishBrainPages && !cur.publishBrainPages && willEncrypt) {
      const dialogOpts = {
        type: 'warning' as const,
        title: 'Publish meeting intelligence?',
        message: 'This publishes readable meeting intelligence to your OneDrive folder.',
        detail:
          'Plain-text account/people/deal pages and meeting note cards will be written to your meetings folder (wiki/) so Dust and other tools can read them, even though transcript encryption stays on. Meetings flagged confidential are excluded.',
        buttons: ['Publish', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      }
      const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
      const granted = response === 0
      auditLog('brain.publish.consent', { granted })
      if (!granted) delete (p as Record<string, unknown>).publishBrainPages
      publishConsentAsked = true
    }
    // MQA-070: the same end state — readable meeting intelligence sitting outside the encryption boundary —
    // is reachable from the OTHER direction: publishing already on, encryption turned on afterwards. The
    // gate above justifies its modal by that STATE, not by which toggle happened to arrive last, yet only
    // one of the two edges into it was gated, so this one flipped silently while the Privacy copy started
    // promising "contents stay locked to this device" over a folder that still holds a plaintext wiki/ —
    // and keeps regenerating it on every later merge. Declining drops only encryptTranscripts: nothing is
    // deleted (the wiki was written under its own explicit consent and stays the user's, per the QA #9
    // no-side-effect rule), and the rest of the patch still saves. Suppressed when the gate above already
    // asked about this exact combination in the same patch — one decision, not two modals.
    const willPublish = 'publishBrainPages' in p ? !!p.publishBrainPages : cur.publishBrainPages
    if (!publishConsentAsked && 'encryptTranscripts' in p && p.encryptTranscripts && !wasEncrypted && willPublish) {
      const dialogOpts = {
        type: 'warning' as const,
        title: 'Keep publishing meeting intelligence?',
        message: 'Encrypting transcripts does not encrypt your published wiki.',
        detail:
          'Publish meeting intelligence is on, so plain-text account/people/deal pages and meeting note cards stay in your meetings folder (wiki/) and keep being rewritten there in plain text after every new meeting — outside the at-rest encryption you are turning on. Meetings flagged confidential are excluded. Cancel to leave encryption off, or turn publishing off first.',
        buttons: ['Turn on encryption', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      }
      const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
      const granted = response === 0
      auditLog('brain.publish.consent', { granted, at: 'encryption-enabled' })
      if (!granted) delete (p as Record<string, unknown>).encryptTranscripts
    }
    await applySettingsSetGuards(p, cur, disconnectProvider)
    if ('operatorUrl' in p && resolveOperatorBaseUrl({ operatorUrl: p.operatorUrl }) !== resolveOperatorBaseUrl(cur)) {
      Object.assign(p, {
        operatorLicenseToken: '',
        operatorLicenseJti: '',
        operatorLicenseLast4: '',
        operatorLicenseExpiresAt: null,
        operatorIngestSecret: '',
        ...OPERATOR_REPORTING_SETTINGS_DEFAULTS
      })
    }
    if (
      ('operatorUrl' in p && p.operatorUrl !== cur.operatorUrl) ||
      ('operatorIngestSecret' in p && p.operatorIngestSecret !== cur.operatorIngestSecret)
    ) {
      Object.assign(p, {
        operatorTier: null,
        operatorEntitlements: null,
        operatorEntitlementsAt: 0,
        operatorIntegrationsVersion: 0
      })
    }
    const next = setSettingsWithSpeakerPolicy(p)
    speechPackDesktop?.refresh()
    auditLog('settings.changed', { keys: Object.keys(p) })
    // Both onboarding transitions replace the window only after this handler replies: `onboarding:enter`
    // for Replay, `onboarding:exit` for Act 6. Never destroy this renderer in the middle of its invoke.
    if (next.onboardingDone && win && !win.isDestroyed() && !onboardingExclusiveLive()) {
      const layout = resolveOverlayPresentation({
        placement: parseOverlayPlacement(next.overlayPlacement),
        layout: parseOverlayLayout(next.overlayLayout)
      }).layout
      const layoutChanged = cur.overlayLayout !== next.overlayLayout
      const placementChanged = cur.overlayPlacement !== next.overlayPlacement
      if (overlayUsesHover(layout)) {
        // Re-arm on every settings write, not only a layout change. CDP setSettings(Hide)
        // while already Hide used to leave a dead watch until tray Show/Hide.
        startOverlayCursorWatch()
        if (layoutChanged) {
          // Switching to Hide/Island must park. A leftover Circle pill or Settings-tall
          // ghost was Ultron 880×1017 + Expand Métis. Keep a real Settings panel open.
          applyOverlayChrome({ type: 'clear-minimized' })
          if (
            !settingsSurfaceOpen() &&
            shouldParkHoverRestAfterLeavingSurface({
              layout,
              pointerInIslandOrBar: pointerInIslandOrBar({ ignoreWindow: true })
            })
          ) {
            parkOverlayForLayoutChange()
          }
          // Re-apply the new layout's opacity and click-through whether or not it parked here.
          applyOverlaySurfaceChrome()
          applyHideClickThrough()
        } else if (placementChanged && !settingsSurfaceOpen()) {
          // Physical placement changes do not imply a chrome change. Preserve whether the overlay is
          // parked or revealed, but move it immediately to its valid position.
          const display = screen.getDisplayMatching(win.getBounds())
          if (islandResting()) {
            const park = parkedOverlayBounds(layout, display)
            currentWidth = park.width
            overlayCursorWatchHovering = false
            applyOverlayChrome({ type: 'placement-moved' }) // band moved; Hide latch ends
            applyOverlaySurfaceChrome()
            commitParkedOverlayBounds(park)
            applyHideClickThrough()
          } else if (resolvedOverlayPlacementForDisplay(display) === 'right-edge') {
            applyRightEdgeBounds('open', display)
          } else {
            const b = win.getBounds()
            const position = overlayPositionForDisplay(b.width, b.height, layout, display, ISLAND_TOP_MARGIN)
            userAnchor.set(position.y)
            win.setBounds({ ...b, ...position }, false)
          }
        }
      } else if (layoutChanged || placementChanged) {
        stopOverlayCursorWatch()
        restoreBarWidth()
      }
      if (layoutChanged || placementChanged) noteOverlay('settings')
    }
    if (
      cur.onboardingDone === false &&
      next.onboardingDone === true &&
      win &&
      !win.isDestroyed() &&
      !overlayWindowTransparent
    ) {
      armCompletedOnboardingExitFallback(win)
    }
    // Flipping follow-up memory is itself a conversation boundary. Without this, turning it ON would
    // retroactively inherit the Q&A recorded — and the Dust conversation created — while the user was
    // being told each question "starts completely fresh" (review finding, 2026-08-04). Zeroing the idle
    // clock makes the gate's staleness check trip on the very next plain ask, clearing both carriers;
    // the renderer clears its own history refs on the same transition (App.tsx effect).
    if ('askFollowUpMemory' in p && next.askFollowUpMemory !== cur.askFollowUpMemory) {
      resetDustConversation()
      lastPlainAskAt = 0
    }
    // Start/stop background screen pre-analysis to match the new settings (backgroundScreenContext toggle,
    // or Local AI being enabled/disabled/provisioned) — takes effect immediately, no relaunch.
    refreshScreenPreprocess()
    voiceActions?.refresh()
    conversation.refresh()
    // At-rest encryption just turned on → purge any previously-built CLEARTEXT knowledge graph so it
    // can't leak meeting topics/entities the encryption is meant to protect. (Builds are already
    // blocked while encryption is on, so no graph will be regenerated until it's turned back off.)
    if (!wasEncrypted && next.encryptTranscripts && purgeGraphArtifacts()) {
      auditLog('graph.purged', { reason: 'encryption-enabled' })
    }
    // publishBrainPages turned off → the wiki mirror is derived-never-canonical, so delete it outright
    // (audit-logged). Turned on → materialize it right away instead of waiting for the next meeting/merge.
    if (cur.publishBrainPages && !next.publishBrainPages) {
      const r = removeWiki(next)
      auditLog('brain.publish.disabled', { ok: r.ok })
    } else if ('publishBrainPages' in p && next.publishBrainPages && !cur.publishBrainPages) {
      // Materialize the wiki ONLY when the user EXPLICITLY turned publishing on in THIS patch (it has
      // already passed the consent gate above). Never fire on a derived/side-effect flip of the value
      // caused by an unrelated setting change — that was the silent-publish path in QA #9.
      // Deliberately not awaited (a full regen must not hold up the settings save), but the rejection is
      // observed: escaping as an unhandledRejection writes a crash-*.log + an app.crash audit line for a
      // failed publish that never crashed anything (MQA-075, same shape as recallSetConfidential).
      void publishAll(next).catch((error) =>
        mainLog.error(`[publish] initial wiki build failed: ${error instanceof Error ? error.message : String(error)}`)
      )
    }
    win?.setContentProtection(contentProtectionOn())
    syncIntelContentProtection() // keep the dashboard window's Private View in lockstep with the overlay
    syncHomeAfterSettings() // G51: and the Home window's, with its role and quiet cues
    // Only reconfigure the OS login item when that setting actually changed. Calling it on every
    // unrelated save is wasteful and, on unsigned/dev builds, logs a noisy "Operation not permitted".
    // The cache is re-read from the OS after the write, so a refused login item never shows as on (HIG).
    if ('launchAtLogin' in p) applyLoginItem(next.launchAtLogin, refreshLoginItemOpenAtLoginCache)
    if ('keepOnTop' in p && win && !win.isDestroyed()) applyOverlayAlwaysOnTop(win)
    // Shortcuts may have changed — re-register from the new settings, then rebuild the tray menu so its
    // accelerator labels reflect the new bindings instead of the ones baked in at createTray() boot time.
    registerShortcuts()
    rebuildTrayMenu()
    if (cur.operatorUrl !== next.operatorUrl || cur.operatorIngestSecret !== next.operatorIngestSecret) {
      startOperatorRuntime(() => getSettings(), operatorRuntimeHooks())
      startOperatorOverlayPoll(() => getSettings())
      notifySettingsChanged()
    } else if (overlaySurfaceSettingsChanged(cur, next)) notifySettingsChanged() // the window moved; the page follows
    return publicSettings()
  })

  // Explicit recovery for an existing file-backend profile whose key is still wrapped by a Keychain
  // this build cannot unlock. The native confirmation is deliberately before any filesystem mutation;
  // archiveEncryptedProfile() moves the encrypted files into a hidden, reversible recovery folder.
  ipcMain.handle(IPC.settingsRecoverProfile, async (e) => {
    assertMainWindow(e)
    const dialogOpts = {
      type: 'warning' as const,
      title: 'Create a new local profile?',
      message: 'Métis cannot unlock your existing encrypted profile.',
      detail:
        'Métis will preserve the existing encrypted settings, API keys, and sign-in cache in a hidden recovery folder inside its data folder, then start a fresh local profile. Nothing is deleted. Restore Keychain access later and the archived files can be put back to recover the old profile.',
      buttons: ['Create new local profile', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    }
    const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
    if (response !== 0) return { ok: false, canceled: true }
    try {
      speechDesktop?.invalidate('profile-recovery')
      resetSpeechAuthProfile()
      await credentialLifecycle.onProfileReset() // copies outside the profile files (Dust CLI seed) go before the archive
      const archive = archiveEncryptedProfile()
      completeSpeechAuthProfileReset()
      recoveredDraftCount.resetForProfileRecovery()
      publishRecoveredDraftCount()
      auditLog('settings.profile_recovered', { movedFiles: archive.files.length })
      return {
        ok: true,
        backupName: archive.backupDir.split(/[\\/]/).pop(),
        movedFiles: archive.files.length
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not create a recovery archive.'
      }
    }
  })

  // --- Licensing (phone-home activation; see main/license.ts) ---
  ipcMain.handle(IPC.operatorOpen, (e) => {
    assertMainWindow(e)
    const url = resolveOperatorBaseUrl(getSettings())
    if (url) void shell.openExternal(url).catch(() => undefined)
  })
  // A candidate licence is verified by the service before it replaces a working credential (operator-license-service.ts).
  ipcMain.handle(IPC.operatorLicenseActivate, async (e, payload: unknown) => {
    assertMainWindow(e)
    return activateOperatorLicenseFromIpc(payload)
  })
  registerOperatorReportingIpc({
    ipcMain,
    assertMainWindow,
    snapshot: operatorReportingSnapshot,
    requireAuth,
    planSnapshot: () => operatorPlanSnapshot(Date.now(), operatorFundedProviders())
  })
  // Read-only Operator status snapshot for Settings (local settings + in-memory integrations state
  // only, never touches the network) — mirrors licenseStatus's own "local settings only" contract.
  ipcMain.handle(IPC.operatorStatus, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return OPERATOR_STATUS_SIGNED_OUT
    const s = getSettings()
    return {
      configured: operatorManaged(s),
      fundedProviders: operatorFundedProviders(),
      // An auto reporting seat shows as unlicensed here; O12 surfaces its status through operatorReportingStatus.
      tier: s.operatorTier === 'reporting' ? null : s.operatorTier,
      entitlements: s.operatorTier === 'reporting' ? null : s.operatorEntitlements,
      licenseLast4: s.operatorLicenseLast4,
      licenseExpiresAt: s.operatorLicenseExpiresAt,
      // Never the raw credential itself — only whether one exists and its last4, same discipline as
      // every other credential surfaced to the renderer (licenseLast4, vault key last4s).
      integrations: operatorIntegrationsSnapshot().integrations.map((i) => ({
        id: i.id,
        kind: i.kind,
        label: i.label,
        hasCredential: !!i.credential,
        last4: i.credential ? i.credential.slice(-4) : ''
      })),
      mcpServers: registeredOperatorMcpServers().map((m) => ({
        id: m.id,
        kind: m.kind,
        label: m.label,
        tools: m.tools ?? []
      }))
    }
  })
  ipcMain.handle(IPC.licenseActivate, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (denyIfLimited('license-activate')) return { ok: false, error: RATE_LIMIT_USER_MESSAGE }
    // No requireAuth() here on purpose: license enforcement outranks SSO (see the boot-gate ordering in
    // App.tsx). If activation required a signed-in session, a device blocked by the license gate could
    // never activate before reaching the SSO screen — a sign-in-to-activate / activate-to-sign-in
    // deadlock. The license key itself is the credential being checked; there's nothing an SSO session
    // would additionally protect here.
    const parsed = LicenseActivatePayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    // Anti-self-licensing: when an enterprise pins licenseServerUrl via managed-config (locks the key),
    // ignore any renderer-supplied URL and activate ONLY against the pinned server. Otherwise a customer
    // could point activation at a fake localhost server that always returns ok:true and self-license.
    // With the key unlocked (the default / single-operator case) the supplied URL is used as before.
    const urlLocked = getLockedKeys().includes('licenseServerUrl')
    const serverUrl = urlLocked ? getSettings().licenseServerUrl || parsed.data.serverUrl : parsed.data.serverUrl
    return activateLicenseForRenderer(serverUrl, parsed.data.licenseKey)
  })
  ipcMain.handle(IPC.cloudflareConnect, (e) => {
    assertMainWindow(e)
    const target = cloudflareConnectTarget(getSettings())
    if (!target.ok) return target
    void shell.openExternal(target.href).catch(() => undefined)
    return target
  })
  // Read-only, local settings only — never touches the network. Mirrors metricsRead's pattern of
  // returning a safe empty/default shape (rather than throwing) when signed out.
  ipcMain.handle(IPC.licenseStatus, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) {
      return {
        licenseServerUrl: '',
        licenseCompanyName: '',
        licenseSeatCap: 0,
        licenseExpiresAt: null,
        licenseValid: false,
        licenseLastValidatedAt: 0,
        licenseGateEnabled: false,
        leaseExpiresAt: null,
        trialActive: false,
        trialDaysRemaining: 0
      }
    }
    const s = getSettings()
    // Act 5 (MQA-281/282): lease/trial status is live-verified (licenseDisplayStatus), not a raw
    // settings echo — a tampered/expired licenseLease string must never read back as "active".
    const display = licenseDisplayStatus()
    return {
      licenseServerUrl: s.licenseServerUrl,
      licenseCompanyName: s.licenseCompanyName,
      licenseSeatCap: s.licenseSeatCap,
      licenseExpiresAt: s.licenseExpiresAt,
      licenseValid: s.licenseValid,
      licenseLastValidatedAt: s.licenseLastValidatedAt,
      licenseGateEnabled: s.licenseGateEnabled,
      leaseExpiresAt: display.leaseExpiresAt,
      trialActive: display.trialActive,
      trialDaysRemaining: display.trialDaysRemaining
    }
  })
  // Startup-gate verdict for App.tsx's <LicenseGate/>. Deliberately NOT behind requireAuth(): this is
  // the check that decides whether the app runs at all, so it must be reachable even before an SSO
  // sign-in — otherwise a revoked/unlicensed customer would be stuck behind (or burn) an SSO round trip
  // before ever learning why they're blocked. Nothing here is sensitive beyond gateEnabled/allowed/reason.
  ipcMain.handle(IPC.licenseGate, (e) => {
    assertMainWindow(e)
    const verdict = checkLicenseGrace()
    return { gateEnabled: getSettings().licenseGateEnabled, ...verdict }
  })
  // Informational read of the server's declared license-gate intent (GET /license/config) — used by the
  // onboarding ActLicense scene. No requireAuth(): reachable before sign-in, like licenseGate above, and
  // the server route itself is unauthenticated (see license-server/lib/license-gate.mjs's header).
  ipcMain.handle(IPC.licenseConfig, async (e, payload: unknown) => {
    assertMainWindow(e)
    const parsed = LicenseConfigPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    return fetchLicenseConfig(parsed.data.serverUrl)
  })

  // Member pass (Phase 5). DTOs only — no JWS, no raw serial, no raw key returned.
  ipcMain.handle(IPC.identitySnapshot, (e) => {
    assertMainWindow(e)
    return identitySnapshot()
  })
  ipcMain.handle(IPC.memberLicenseActivate, async (e, payload: unknown) => {
    assertMainWindow(e)
    const parsed = MemberActivatePayloadSchema.safeParse(payload)
    if (!parsed.success) {
      const status = memberLicenseStatus()
      return { ok: false, error: 'invalid', status: { ...status, error: 'invalid' } }
    }
    return activateMemberLicense(parsed.data.licenseKey)
  })
  ipcMain.handle(IPC.memberLicenseDeactivate, (e) => {
    assertMainWindow(e)
    return deactivateMemberLicense()
  })
  ipcMain.handle(IPC.memberLicenseStatus, (e) => {
    assertMainWindow(e)
    return memberLicenseStatus()
  })
  ipcMain.handle(IPC.memberLicenseVerifyCached, (e) => {
    assertMainWindow(e)
    return verifyCachedMemberLicense()
  })
  ipcMain.handle(IPC.memberLicenseImportFile, async (e) => {
    assertMainWindow(e)
    const win = BrowserWindow.fromWebContents(e.sender)
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: 'Choose a license.metis file',
          filters: [{ name: 'Métis license', extensions: ['metis'] }],
          properties: ['openFile']
        })
      : await dialog.showOpenDialog({
          title: 'Choose a license.metis file',
          filters: [{ name: 'Métis license', extensions: ['metis'] }],
          properties: ['openFile']
        })
    if (picked.canceled || !picked.filePaths[0]) {
      const status = memberLicenseStatus()
      return { ok: false, error: 'invalid', status }
    }
    let raw = ''
    try {
      raw = readFileSync(picked.filePaths[0], 'utf8')
    } catch {
      const status = memberLicenseStatus()
      return { ok: false, error: 'invalid', status: { ...status, error: 'invalid' } }
    }
    return importLicenseMetis(raw, 'file')
  })

  // --- Provider API keys ---
  ipcMain.handle(IPC.setApiKey, (e, payload: unknown) => {
    assertMainWindow(e)
    // Trust boundary is main, not the renderer — block persisting an attacker-supplied credential for an
    // unauthenticated caller when auth is enforced. Return the current (unchanged) hasKeys map so the
    // shape matches the normal success return exactly; no key is written.
    if (!requireAuth()) return { hasKeys: hasKeysMap() }
    const parsed = SetApiKeyPayloadSchema.parse(payload)
    setApiKey(parsed.provider, parsed.key)
    if (parsed.provider === 'dust' && parsed.key.trim()) retireDustOAuthSession() // a pasted key must outlive OAuth refresh
    // MQA-003/MQA-004: the recorded "this key is broken" verdict was about the OLD credential. Clearing
    // it here is what makes pasting a working key feel like it fixed the problem immediately, instead of
    // the provider staying demoted and flagged until the cooldown happened to expire.
    resetProviderHealth(parsed.provider)
    resetHeadroom(parsed.provider) // the old key's remaining-budget snapshot is meaningless for a new key
    // setApiKey() silently treats an empty/whitespace key as "clear the saved key" (store.ts) — audit the
    // actual effect, not just the channel name, so a credential removal is never mislabeled as a set.
    auditLog(parsed.key.trim() ? 'key.set' : 'key.removed', { provider: parsed.provider })
    return { hasKeys: hasKeysMap() }
  })

  // MQA-261: put the shipped Cloudflare key back. Main-window-gated like every other credential write —
  // the Intelligence window's reader preload must never reach a key mutation.
  //
  // resetProviderHealth is not incidental: the reason a user reaches for this is usually that asks started
  // failing, and a recorded auth verdict against 'cloudflare' would otherwise keep the restored key
  // demoted until it happened to succeed. Same pairing setApiKey and clearApiKey already use.
  ipcMain.handle(IPC.restoreEmbeddedCloudflareKey, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Unlock Metis first.', hasKeys: hasKeysMap() }
    const result = restoreEmbeddedCloudflareKey()
    if (result.ok) {
      resetProviderHealth('cloudflare')
      resetHeadroom('cloudflare')
    }
    return { ...result, hasKeys: hasKeysMap() }
  })

  ipcMain.handle(IPC.clearApiKey, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { hasKeys: hasKeysMap() }
    const parsed = ClearApiKeyPayloadSchema.parse(payload)
    // Removes the key, its health and budget memory, and for Dust the whole pair (see disconnectProvider).
    const { dustRefreshRemoved } = await disconnectProvider(parsed.provider)
    return {
      hasKeys: hasKeysMap(),
      ...(dustRefreshRemoved
        ? {}
        : { error: "Removed the Dust key, but its saved sign-in file couldn't be deleted — remove it manually." })
    }
  })

  ipcMain.handle(IPC.testApiKey, (e, payload: unknown) => {
    assertMainWindow(e)
    // testApiKey() makes an outbound HTTP call to the target provider (SSRF-class surface for an
    // unauthenticated caller when the provider/base URL is attacker-controlled) — gate it like every
    // other privileged handler.
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = TestApiKeyPayloadSchema.parse(payload)
    return testApiKey(parsed.provider, parsed.key)
  })

  // --- Dust integration ---
  ipcMain.handle(IPC.dustListAgents, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    // A transient network blip (the raw "Unexpected network error from DustAPI: TypeError: fetch failed"
    // the user hit while connected) must not surface as a dead end — retry a few times with backoff first.
    let r = await listDustAgents()
    for (let i = 0; !r.ok && isTransient(r.error) && i < 3; i++) {
      await new Promise((res) => setTimeout(res, nextBackoff(i)))
      r = await listDustAgents()
    }
    if (r.ok) return r
    // On-401 self-heal: the Dust OAuth token lasts ~1h; refresh it once and retry so the picker doesn't
    // just go empty when the token lapses between sessions. Branches on dustSessionOrigin — a native-OAuth
    // session must never be refreshed via the CLI path (there is no `dust-cli` keytar item to read) and
    // vice versa.
    if (isDustAuthError(r.error)) {
      const origin = getSettings().dustSessionOrigin
      if (origin === 'oauth') {
        const fresh = await refreshDustOAuthSession()
        if (!fresh.ok || !fresh.token) return r
      } else {
        const s = await refreshDustCliSession()
        if (!s.ok || !s.token || !s.workspaceId) return r
        setApiKey('dust', s.token)
        setSettings({
          dustWorkspaceId: s.workspaceId,
          dustBaseUrl: s.baseUrl || 'https://dust.tt',
          dustTokenMintedAt: Date.now()
        })
      }
      return await listDustAgents()
    }
    // Still unreachable after retries → a clean, actionable message instead of the raw fetch error.
    if (isTransient(r.error)) return { ok: false, error: 'Could not reach Dust. Check your connection and try again.' }
    return r
  })

  // Connect to Dust locally by importing the Dust CLI's keychain session (token + workspace + region).
  // refreshDustCliSession first runs `dust status` so the CLI mints a fresh access token before we read
  // it — without this, a reconnect after the ~1h OAuth token expires imports the stale token (import
  // "succeeds" but every agent call then 401s). Refresh is cheap when the token is still valid.
  ipcMain.handle(IPC.dustImportCli, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const s = await refreshDustCliSession()
    if (!s.ok || !s.token || !s.workspaceId)
      return { ok: false, error: s.error, accessDenied: s.accessDenied, incomplete: s.incomplete }
    setApiKey('dust', s.token)
    setSettings({
      dustWorkspaceId: s.workspaceId,
      dustBaseUrl: s.baseUrl || 'https://dust.tt',
      dustTokenMintedAt: Date.now(),
      dustSessionOrigin: 'cli'
    })
    return { ok: true, workspaceId: s.workspaceId, baseUrl: s.baseUrl }
  })

  // Read-only session probe for the Settings-open live check. CRITICALLY this does NOT call
  // refreshDustCliSession: that runs `dust status`, which rotates the single-use OAuth token, and firing
  // it on mount races the concurrent agent-list load onto a token the rotation just invalidated (a 401
  // cascade). importDustCliSession only READS the keychain — no rotation, no persist — and returns
  // booleans only (the token never crosses to the renderer). A present-but-expired token reports ok:true
  // (it is refreshable on the ask/list path); only a genuinely absent session reports ok:false.
  ipcMain.handle(IPC.dustInstallCli, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const r = await ensureManagedDustCli((p) => {
      const line =
        p.phase === 'downloading' && p.totalBytes
          ? `Downloading Dust CLI… ${Math.floor(((p.receivedBytes ?? 0) / p.totalBytes) * 100)}%`
          : p.phase === 'resolving'
            ? 'Finding the Dust CLI…'
            : p.phase === 'verifying'
              ? 'Verifying Dust CLI…'
              : p.phase === 'extracting'
                ? 'Installing Dust CLI…'
                : p.phase === 'error'
                  ? p.error || 'Dust CLI install failed.'
                  : 'Dust CLI ready.'
      win?.webContents.send(IPC.dustInstallCliProgress, { line })
    })
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })

  ipcMain.handle(IPC.dustProbeSession, async (e) => {
    assertMainWindow(e)
    const s = await importDustCliSession()
    return { ok: s.ok, accessDenied: s.accessDenied, incomplete: s.incomplete }
  })

  // Native OAuth sign-in (see main/dust-oauth.ts). `pendingDustLogin` bridges a successful poll to the workspace
  // pick: the tokens never cross to the renderer, so they wait here. Reset on every dustLoginBegin so a second
  // attempt can never complete against the tokens of an earlier, abandoned one.
  let pendingDustLogin: { accessToken: string; refreshToken: string; region: string } | null = null
  // The device code stays in main. Polling a renderer-supplied code would let a caller complete a login against
  // a code minted out-of-band against the public client id, installing someone else's tokens as this user's.
  let pendingDustDeviceCode: string | null = null
  ipcMain.handle(IPC.dustLoginBegin, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    pendingDustLogin = null
    pendingDustDeviceCode = null
    const r = await beginDustDeviceLogin()
    if (r.ok && r.deviceCode) pendingDustDeviceCode = r.deviceCode
    const { deviceCode: _withheld, ...safe } = r
    return safe
  })
  ipcMain.handle(IPC.dustLoginPoll, async (e) => {
    assertMainWindow(e)
    // Gated like begin: this pair is what writes the credential, and pendingDustLogin is set here, not by begin.
    if (!requireAuth()) return { status: 'error', error: 'Sign in with your Mantu account first.' }
    // Main's own code, never one supplied by the caller (see pendingDustDeviceCode above).
    const deviceCode = pendingDustDeviceCode
    if (!deviceCode) return { status: 'error', error: 'Start the Dust sign-in again.' }
    const r = await pollDustDeviceLoginOnce(deviceCode)
    if (r.status !== 'ok') return { status: r.status, error: 'error' in r ? r.error : undefined }
    pendingDustLogin = { accessToken: r.accessToken, refreshToken: r.refreshToken, region: r.region }
    const ws = await listDustWorkspacesForToken(r.accessToken, r.region)
    if (!ws.ok) return { status: 'error', error: ws.error }
    return { status: 'ok', workspaces: ws.workspaces }
  })
  ipcMain.handle(IPC.dustLoginPickWorkspace, async (e, workspaceIdRaw: unknown) => {
    assertMainWindow(e)
    // This step persists the tokens (completeDustOAuthLogin), so it is gated too, not just the begin step.
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const workspaceId = typeof workspaceIdRaw === 'string' ? workspaceIdRaw : ''
    if (!workspaceId) return { ok: false, error: 'Missing workspace id.' }
    if (!pendingDustLogin) return { ok: false, error: 'Sign-in session expired — start again.' }
    completeDustOAuthLogin({ ...pendingDustLogin, workspaceId })
    pendingDustLogin = null
    pendingDustDeviceCode = null // consumed — a finished login must not leave a pollable code behind
    showQuietNotification({
      title: 'Dust connected',
      body: 'Métis is linked to your Dust workspace.',
      directRequest: true
    })
    return { ok: true }
  })
  registerDustLoginCancelIpc({ ipcMain, assertMainWindow, cancel: cancelDustDeviceLogin })

  // --- CLI providers (Claude Code / Codex / Gemini) ---
  // CLI provider detection/testing/setup (claude-cli, codex-cli).
  ipcMain.handle(IPC.cliDetect, (e, provider: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    // Validate against the known provider enum (parse, don't blind-cast) — an unrecognized string falls
    // back to the default CLI provider instead of reaching detectCli() as a bogus id.
    const parsed = ProviderIdSchema.safeParse(provider)
    return detectCli(parsed.success ? parsed.data : 'claude-cli')
  })
  ipcMain.handle(IPC.cliTest, async (e, provider: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsedProvider = ProviderIdSchema.safeParse(provider)
    const p = parsedProvider.success ? parsedProvider.data : 'claude-cli'
    // Zero-token session probe. A billed testCli turn would treat Claude's weekly cap as "not
    // connected" and auto-send a prompt — Connect must never do that. Weekly-limit is ok: true.
    const r = await connectCliSession(p)
    if (r.ok) markCliConnected(p, r.session, r.error)
    return r
  })
  // MQA-062: the Settings AI tab calls this on open (as Settings live-checks Dust): connect a newly signed-in CLI, then
  // re-verify the flagged ones. Gated like every settings-writing handler; returns the fresh snapshot.
  ipcMain.handle(IPC.cliVerifySessions, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return publicSettings()
    await autoSelectCliSessions()
    await verifyCliSessions()
    return publicSettings()
  })
  // Parse, never cast: setupCli / installCli / loginCli put the provider id into temp-file names and
  // child-process arguments, so a renderer-supplied string outside the ProviderId enum must not reach
  // them (cliDetect / cliTest above already do this; these three were still blind-casting).
  const cliProviderArg = (provider: unknown): ProviderId => {
    const parsed = ProviderIdSchema.safeParse(provider)
    return parsed.success ? parsed.data : 'claude-cli'
  }
  ipcMain.handle(IPC.cliSetup, (e, provider: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    return setupCli(cliProviderArg(provider))
  })
  ipcMain.handle(IPC.cliInstall, (e, provider: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const p = cliProviderArg(provider)
    return installCli(p, (line) => win?.webContents.send(IPC.cliInstallProgress, { provider: p, line }))
  })
  ipcMain.handle(IPC.cliLogin, (e, provider: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    return loginCli(cliProviderArg(provider))
  })

  // --- MCP connections: BidStack CRM push + Plane "Book next steps" ---
  // Generalized from the old single-connection BidStack-only handlers (Settings → Mantu Intelligence
  // cards + Review's "Push to CRM" / "Book next steps"). `connectionId` identifies WHICH
  // settings.mcpConnections entry a call targets (id === kind in v1 — see McpConnectionSchema in
  // shared/ipc.ts). ClickUp OAuth Connect + create-task push live here (docs/design/CLICKUP-PUSH.md).

  // Default display label for a connection id BEFORE it has ever been saved (so "Test connection" —
  // which runs before any persistence — still gets a real label for its error/log messages instead of
  // the bare id). Falls back to a previously saved label (reconnect flow) or the id itself.
  const MCP_KIND_LABELS: Record<McpConnectionKind, string> = {
    bidstack: 'Polo Pre-Sales',
    clickup: 'ClickUp',
    plane: 'Plane'
  }
  function mcpLabelFor(connectionId: string): string {
    const existing = getSettings().mcpConnections.find((c) => c.id === connectionId)
    if (existing?.label) return existing.label
    const kind = McpConnectionKindSchema.safeParse(connectionId)
    return kind.success ? MCP_KIND_LABELS[kind.data] : connectionId
  }

  function persistClickupList(list: ClickupList): void {
    const s = getSettings()
    setSettings({ mcpConnections: upsertClickupDestination(s.mcpConnections, list) })
  }

  async function discoverListForClickup(
    conn: McpConnection
  ): Promise<{ ok: true; list: ClickupList } | { ok: false; error: string }> {
    // Lookups go through the read path, which refuses any tool not classified `read` (G64).
    return discoverClickupList({
      tools: conn.tools,
      saved: savedClickupList(conn),
      callTool: (toolName, args) =>
        mcpCallRuntime().read({
          target: mcpTargetFor(conn),
          toolName,
          args,
          transport: createMcpPushTransport(conn)
        })
    })
  }

  // Wave 4: mcp:push's own MCP tool names are per-connection and user/operator-configured — there is no
  // registry mapping them to the queue's small action-kind enum. A cheap name heuristic is enough for
  // this queue's own purposes (it only affects a retry-log label, never routing): most tools are named
  // for what they do (push_meeting_recap, create_task, log_note, update_deal, …).
  function inferPushActionKind(toolName: string): OutboundActionKind {
    const t = toolName.toLowerCase()
    if (t.includes('deal')) return 'update_deal'
    if (t.includes('task')) return 'create_task'
    return 'log_note'
  }

  // The background half of the retry queue: re-attempts one durable OutboundAction against whatever the
  // named connection's CURRENT endpoint/key are (a retry may run long after the original attempt, so the
  // key may have since been rotated or the connection reconnected). Deliberately does not repeat the
  // interactive handler's ClickUp-401-refresh dance below — that stays exclusive to the live, synchronous
  // path; a ClickUp token that expired between attempts here simply dead-letters like any other repeated
  // failure, which is an acceptable (and honest — "reconnect ClickUp") outcome for a background retry.
  async function retryOutboundAction(action: OutboundAction): Promise<{ ok: boolean; error?: string }> {
    // Re-check disk on every retry tick — a meeting flagged confidential AFTER enqueue must never leave.
    if (action.meetingFile && (await isMeetingConfidentialOnDisk(getSettings(), action.meetingFile))) {
      // Dequeue without sending — returning ok:true removes the entry; a hard error would retry forever.
      auditLog('mcp.push.skipped_confidential', { kind: action.kind, action: action.action, source: 'disk' })
      return { ok: true }
    }
    const s = getSettings()
    const conn = s.mcpConnections.find((c) => c.kind === action.kind)
    if (!conn || !conn.connected || !conn.endpointUrl || !hasMcpApiKey(conn.id)) {
      return { ok: false, error: `${mcpLabelFor(action.kind)} is no longer connected.` }
    }
    // G64: a background retry has no owner at the keyboard. The runtime repeats a write only with a stored approval
    // for these exact arguments; the queue carries none yet, so it is refused ("Confirm again in Review").
    const retried = await mcpCallRuntime().write({
      target: mcpTargetFor(conn),
      toolName: action.toolName,
      args: action.payload,
      transport: createMcpPushTransport(conn)
    })
    return { ok: retried.ok, ...(retried.error ? { error: retried.error } : {}) }
  }

  applyOperatorCrmRetries = async (ids: string[]) => {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return
    const settings = getSettings()
    for (const id of unique) {
      const action = pushQueue.requeue(id)
      if (!action) continue
      const title = typeof action.payload.title === 'string' ? action.payload.title : undefined
      const started = Date.now()
      await recordOperatorCrmSend(settings, {
        id,
        status: 'in_progress',
        title,
        connector: action.kind,
        meetingHash: meetingFileHash(action.meetingFile),
        action: action.action,
        attempt: 1
      })
      const batch = await pushQueue.processIds([id], retryOutboundAction)
      const done = operatorRetryEvent({
        id,
        title,
        connector: action.kind,
        meetingFile: action.meetingFile,
        action: action.action,
        latencyMs: Date.now() - started,
        busy: batch.busy,
        one: batch.results[0]
      })
      if (done) await recordOperatorCrmSend(settings, done)
    }
  }

  // Same minute-ish cadence as the brain reconcile tick (BRAIN_RECONCILE_MS, set up below in
  // app.whenReady) — cheap enough to poll often, and pushQueue.processDue itself no-ops instantly when
  // the queue is empty or every due action is still cooling down on backoff. Lives here (registerIpc),
  // not next to that tick, because retryOutboundAction and mcpLabelFor above are this function's own
  // locals — pulling the timer out to whenReady's scope would mean hoisting both to module scope for no
  // real benefit.
  trackTimer(
    setInterval(() => {
      void pushQueue
        .processDue(retryOutboundAction)
        .catch((e) => mainLog.warn('[mcp-push-queue] processDue tick failed:', e))
    }, 60 * 1000)
  )

  // Test connection: connects + authenticates + lists tools, persists NOTHING (mirrors BidStack's own
  // "Test endpoint" button). Lets the user verify before committing an endpoint/key to disk.
  ipcMain.handle(IPC.mcpTestConnection, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    if (denyIfLimited('mcp-outbound')) return { ok: false, error: RATE_LIMIT_USER_MESSAGE }
    const parsed = McpTestConnectionPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    const testUrl =
      parsed.data.connectionId === 'clickup'
        ? CLICKUP_MCP_ENDPOINT
        : parsed.data.connectionId === 'plane'
          ? PLANE_MCP_PAT_ENDPOINT
          : parsed.data.endpointUrl
    return connectMcp(testUrl, parsed.data.apiKey, parsed.data.extraHeaders, mcpLabelFor(parsed.data.connectionId))
  })

  // Save connection: re-verifies (never trust a stale/unverified endpoint+key) then persists the
  // endpoint/label/headers to settings, the key to the per-connection MCP secrets file, and the
  // discovered tools for the picker.
  ipcMain.handle(IPC.mcpSaveConnection, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    if (denyIfLimited('mcp-outbound')) return { ok: false, error: RATE_LIMIT_USER_MESSAGE }
    const parsed = McpSaveConnectionPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    const { connectionId, apiKey, extraHeaders, label } = parsed.data
    const kindParsed = McpConnectionKindSchema.safeParse(connectionId)
    if (!kindParsed.success) return { ok: false, error: 'Unknown MCP connection id.' }
    // ClickUp / Plane product-connect: never persist a renderer-supplied URL. Polo (bidstack) still
    // uses the user's own endpoint. Advanced Plane is the PAT host; OAuth Connect writes the OAuth host.
    const endpointUrl =
      connectionId === 'clickup'
        ? CLICKUP_MCP_ENDPOINT
        : connectionId === 'plane'
          ? PLANE_MCP_PAT_ENDPOINT
          : parsed.data.endpointUrl
    const r = await connectMcp(endpointUrl, apiKey, extraHeaders, label)
    if (!r.ok) return r
    // MQA-064: mcpSecrets.ts writes user-facing diagnostics for exactly this step ("Encryption is
    // unavailable on this machine…", "Métis can't write to its data folder…"), but they are THROWN. An
    // unhandled throw here rejects the renderer's invoke, and the Settings card has no catch — it sits on
    // "saving" with the deliberately-authored message never reaching the user. Route it through the
    // {ok,error} channel the card already renders, mirroring the provider-key save (Settings.tsx).
    try {
      setMcpApiKey(connectionId, apiKey)
      const s = getSettings()
      const existing = s.mcpConnections.find((c) => c.id === connectionId)
      const entry: McpConnection = {
        id: connectionId,
        kind: kindParsed.data,
        label,
        endpointUrl: endpointUrl.trim(),
        connected: true,
        tools: r.tools ?? [],
        extraHeaders,
        ...(connectionId === 'clickup'
          ? { clickupListId: existing?.clickupListId, clickupListName: existing?.clickupListName }
          : {})
      }
      setSettings({ mcpConnections: [...s.mcpConnections.filter((c) => c.id !== connectionId), entry] })
      if (connectionId === 'clickup') {
        const dest = await discoverListForClickup(entry)
        if (dest.ok) {
          persistClickupList(dest.list)
          auditLog('mcp.connected', { connectionId, tools: (r.tools ?? []).length })
          return { ...r, clickupListId: dest.list.id, clickupListName: dest.list.name }
        }
      }
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : `Could not store the ${label} API key.`
      }
    }
    auditLog('mcp.connected', { connectionId, tools: (r.tools ?? []).length })
    return r
  })

  ipcMain.handle(IPC.mcpDisconnect, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = McpDisconnectPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    const { connectionId } = parsed.data
    const keyRemoved = clearMcpApiKey(connectionId)
    // A no-op for a connection kind that never had one (BidStack, Plane) — only ClickUp's OAuth token
    // pair populates this file, but clearing unconditionally means disconnect never has to know which
    // kinds are OAuth-based.
    const refreshRemoved = clearMcpRefreshToken(connectionId)
    const s = getSettings()
    setSettings({
      mcpConnections: s.mcpConnections.map((c) => (c.id === connectionId ? { ...c, connected: false, tools: [] } : c))
    })
    auditLog('mcp.disconnected', { connectionId, keyFileRemoved: keyRemoved, refreshFileRemoved: refreshRemoved })
    // Don't falsely report a clean disconnect when a secret is still on disk — the connection is marked
    // off, but the user needs to know a file survived so they can remove it manually.
    if (!keyRemoved || !refreshRemoved)
      return {
        ok: false,
        error: `Disconnected, but the stored ${mcpLabelFor(connectionId)} credentials could not be fully deleted — remove them manually.`
      }
    return { ok: true }
  })

  // Push: uses the already-saved endpoint + key for the named connection. Never accepts an endpoint/key
  // from the renderer here — only a previously tested-and-saved connection can push, so a compromised
  // renderer can't redirect the push to an attacker-controlled MCP endpoint by passing arbitrary payload
  // fields.
  ipcMain.handle(IPC.mcpPush, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    if (denyIfLimited('mcp-outbound')) return { ok: false, error: RATE_LIMIT_USER_MESSAGE }
    const parsed = McpPushPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    const { connectionId, meetingFile } = parsed.data
    let toolName = parsed.data.toolName
    let args = parsed.data.args
    const s = getSettings()
    // Wave 4 / QA defense-in-depth: never push confidential meetings. Prefer disk frontmatter over the
    // renderer flag: a buggy UI could omit args.confidential. Unreadable files fail closed. The same read runs
    // again after the owner's card (T39): the card can stay open while the Review toggle is still live.
    const argConfidential =
      args && typeof args === 'object' && (args as { confidential?: unknown }).confidential === true
    const confidentialHold = async (): Promise<string | null> => {
      const onDisk = meetingFile ? await isMeetingConfidentialOnDisk(getSettings(), meetingFile) : false
      if (!onDisk && !argConfidential) return null
      auditLog('mcp.push.skipped_confidential', { connectionId, tool: toolName, source: onDisk ? 'disk' : 'args' })
      return 'This meeting is marked confidential — push is blocked.'
    }
    const held = await confidentialHold()
    if (held) return { ok: false, error: held }
    const conn = s.mcpConnections.find((c) => c.id === connectionId)
    if (!conn || !conn.connected || !conn.endpointUrl || !hasMcpApiKey(connectionId)) {
      return {
        ok: false,
        error: `${mcpLabelFor(connectionId)} is not connected. Set it up in Settings → Brain, under Connections.`
      }
    }
    let clickupList: ClickupList | undefined
    if (connectionId === 'clickup') {
      const dest = await discoverListForClickup(conn)
      if (!dest.ok) return dest
      clickupList = dest.list
      const prepared = prepareClickupPush({
        tools: conn.tools,
        list: dest.list,
        rendererTool: toolName,
        rendererArgs: args
      })
      if (!prepared.ok) return prepared
      toolName = prepared.toolName
      args = prepared.args
    }
    // Only a tool the user actually saw and picked when the connection was tested/saved may be invoked —
    // otherwise a compromised or buggy renderer call could reach an unintended (possibly destructive) MCP
    // tool on the user's live connection. ClickUp create-task is remapped above from the saved tools list.
    if (!conn.tools.includes(toolName)) {
      return { ok: false, error: `Unknown ${conn.label} tool.` }
    }
    const started = Date.now()
    // G64: classified, confirmed on the owner's card and ActionGuard-approved before anything leaves. The ClickUp /
    // Plane 401 refresh-and-retry lives inside the transport and reuses that one approval.
    const meetingBase = meetingFile ? meetingFile.split(/[/\\]/).pop() || meetingFile : undefined
    const crmId = outboundActionId({ kind: conn.kind, toolName, meetingFile: meetingBase, payload: args })
    // The queue's per-action sending mark: the retry tick cannot send this action while the live attempt does.
    let r: McpCallResult | null = await pushQueue.withSend(crmId, () =>
      mcpCallRuntime().write({
        target: mcpTargetFor(conn),
        toolName,
        args,
        ownerWebContentsId: e.sender.id,
        recheck: confidentialHold,
        transport: createMcpPushTransport(conn)
      })
    )
    if (!r) return { ok: false, error: 'This push is already being sent.' }
    auditLog('mcp.push', { connectionId, tool: toolName, ok: r.ok })
    const crmTitle = typeof args.title === 'string' ? args.title : undefined
    const actionKind = inferPushActionKind(toolName)
    if (shouldIngestCrm(false)) {
      void recordOperatorCrmSend(
        getSettings(),
        buildCrmIngestEvent({
          id: crmId,
          ok: r.ok,
          title: crmTitle,
          connector: connectionId,
          meetingFile: meetingBase,
          action: actionKind,
          attempt: 1,
          latencyMs: Date.now() - started,
          result: r.result,
          error: r.error
        })
      )
    }
    if (r.ok) {
      appendTimeSavedEvent({
        kind: 'mcp-push',
        estimatedMinutes: estimateMcpPushMinutes(),
        connector:
          connectionId === 'bidstack' || connectionId === 'plane' || connectionId === 'clickup' ? connectionId : 'none',
        ids: { tool: toolName }
      })
    }
    // Wave 4: a FAILURE also goes into the durable retry queue. Idempotent enqueue.
    if (!r.ok && r.refusal !== 'owner_state_changed') {
      pushQueue.enqueue({
        id: crmId,
        kind: conn.kind,
        action: actionKind,
        toolName,
        payload: args,
        ...(meetingBase ? { meetingFile: meetingBase } : {})
      })
      if (connectionId === 'clickup' && r.error) {
        r = { ...r, error: loudClickupError(r.error, r.error) }
      }
    }
    if (r.ok && connectionId === 'clickup' && clickupList) {
      persistClickupList(clickupList)
      return { ...r, destinationName: clickupList.name, taskUrl: parseTaskUrl(r.result) }
    }
    return r
  })

  // ClickUp has no endpoint/key form — one button runs the OAuth 2.1 + PKCE consent flow (opens the
  // system browser), then persists exactly like mcpSaveConnection does for a pasted key.
  ipcMain.handle(IPC.mcpClickupConnect, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const tokens = await runClickupOAuth()
    if (!tokens.ok || !tokens.accessToken) return { ok: false, error: tokens.error || 'Could not connect ClickUp.' }
    const r = await connectMcp(CLICKUP_MCP_ENDPOINT, tokens.accessToken, {}, 'ClickUp')
    if (!r.ok) return r
    try {
      setMcpApiKey('clickup', tokens.accessToken)
      setMcpRefreshToken('clickup', tokens.refreshToken ?? '')
      const s = getSettings()
      const entry: McpConnection = {
        id: 'clickup',
        kind: 'clickup',
        label: 'ClickUp',
        endpointUrl: CLICKUP_MCP_ENDPOINT,
        connected: true,
        tools: r.tools ?? [],
        extraHeaders: {},
        clickupListId: savedClickupList(s.mcpConnections.find((c) => c.id === 'clickup'))?.id,
        clickupListName: savedClickupList(s.mcpConnections.find((c) => c.id === 'clickup'))?.name
      }
      setSettings({ mcpConnections: [...s.mcpConnections.filter((c) => c.id !== 'clickup'), entry] })
      const dest = await discoverListForClickup(entry)
      if (dest.ok) {
        persistClickupList(dest.list)
        auditLog('mcp.connected', { connectionId: 'clickup', tools: (r.tools ?? []).length })
        return { ...r, clickupListId: dest.list.id, clickupListName: dest.list.name }
      }
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : 'Could not store the ClickUp connection.'
      }
    }
    auditLog('mcp.connected', { connectionId: 'clickup', tools: (r.tools ?? []).length })
    return r
  })

  // Names the destination without creating a task. Review calls this on Push to ClickUp (user click)
  // when the seat is already connected but has no stored list — Confirm stays disabled until named.
  ipcMain.handle(IPC.mcpClickupDiscoverDestination, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    if (denyIfLimited('mcp-outbound')) return { ok: false, error: RATE_LIMIT_USER_MESSAGE }
    const s = getSettings()
    const conn = s.mcpConnections.find((c) => c.id === 'clickup')
    if (!conn || !conn.connected || !conn.endpointUrl || !hasMcpApiKey('clickup')) {
      return { ok: false, error: 'ClickUp is not connected. Set it up in Settings → Brain, under Connections.' }
    }
    const dest = await discoverListForClickup(conn)
    if (!dest.ok) return dest
    persistClickupList(dest.list)
    return { ok: true as const, clickupListId: dest.list.id, clickupListName: dest.list.name, tools: conn.tools }
  })

  ipcMain.handle(IPC.mcpPlaneConnect, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const tokens = await runPlaneOAuth()
    if (!tokens.ok || !tokens.accessToken || !tokens.clientId || !tokens.clientSecret) {
      return { ok: false, error: tokens.error || 'Could not connect Plane.' }
    }
    const r = await connectMcp(PLANE_MCP_OAUTH_ENDPOINT, tokens.accessToken, {}, 'Plane')
    if (!r.ok) return r
    try {
      // Save client + tokens together only now that connectMcp has proven the access token works (P4-F2; see planeOAuth.ts's file header).
      savePlaneClientAndTokens(
        { clientId: tokens.clientId, clientSecret: tokens.clientSecret },
        { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? '' }
      )
      const s = getSettings()
      const entry: McpConnection = {
        id: 'plane',
        kind: 'plane',
        label: 'Plane',
        endpointUrl: PLANE_MCP_OAUTH_ENDPOINT,
        connected: true,
        tools: r.tools ?? [],
        extraHeaders: {}
      }
      setSettings({ mcpConnections: [...s.mcpConnections.filter((c) => c.id !== 'plane'), entry] })
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : 'Could not store the Plane connection.'
      }
    }
    auditLog('mcp.connected', { connectionId: 'plane', tools: (r.tools ?? []).length })
    return r
  })

  // --- Auth ---
  ipcMain.handle(IPC.authStatus, (e) => {
    assertMainWindow(e)
    return authStatus()
  })
  ipcMain.handle(IPC.authSignIn, async (e) => {
    assertMainWindow(e)
    const status = await authSignIn()
    if (status.ok && status.configured !== false) setSettings({ microsoftAuth: 'signedIn' })
    // The session is already saved. Account-switch cleanup still runs before enrolment, but a
    // clearer that never settles must not keep the sign-in reply — that is the spinner that stays
    // up after Microsoft has finished.
    if (status.ok && status.configured) {
      await handoffAfterSignIn(() => credentialLifecycle.onSignedIn(enrollmentOnSignedIn))
    }
    // MQA-236: no prewarmCapture() here anymore — it takes a REAL frame, and signing in is not screen
    // intent. The warm rides hovering the Capture button (Bar.tsx), the moment intent is signalled.
    prewarmCli() // warm the CLI binary cache so the first CLI ask doesn't stall on a login-shell lookup
    refreshScreenPreprocess() // start background screen pre-analysis if eligible now that we're signed in
    voiceActions?.onSignedIn()
    return status
  })
  ipcMain.handle(IPC.authSignOut, async (e) => {
    assertMainWindow(e)
    hardStopInputSession('sign-out')
    speechDesktop?.invalidate('auth-signout')
    authSignOut()
    setSettings({ microsoftAuth: 'signedOut' })
    await importJobs?.cancelAll()
  })
  // --- Calendar ---
  ipcMain.handle(IPC.timeSavedRead, (e) => {
    assertMainWindow(e)
    if (!requireAuth())
      return {
        savedMinutes: 0,
        byKind: { 'note-taking': 0, 'second-brain': 0, 'email-summary': 0, 'mcp-push': 0 },
        events: 0,
        recent: []
      }
    return summarizeTimeSaved()
  })
  ipcMain.handle(IPC.timeSavedRecord, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = TimeSavedRecordPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid time-saved event.' }
    return appendTimeSavedEvent({ kind: parsed.data.kind, estimatedMinutes: estimateEmailSummaryMinutes() })
  })
  ipcMain.handle(IPC.outlookWriteStatus, async (e) => {
    assertMainWindow(e)
    if (getSettings().microsoftAuth === 'skipped') return { signedIn: false, canDraft: false, canEvent: false }
    if (!requireAuth()) return { signedIn: false, canDraft: false, canEvent: false }
    return outlookWriteStatus()
  })
  ipcMain.handle(IPC.outlookCreateDraft, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = OutlookDraftPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid draft.' }
    return runConnectorWrite('outlook.draft.create', parsed.data, { ownerWebContentsId: e.sender.id })
  })
  ipcMain.handle(IPC.outlookCreateEvent, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = OutlookEventPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid event.' }
    return runConnectorWrite('outlook.event.create', parsed.data, { ownerWebContentsId: e.sender.id })
  })
  ipcMain.handle(IPC.mcpWriteTargets, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return []
    const outlook = await outlookWriteStatus()
    return resolveWriteTargets({
      connections: getSettings().mcpConnections,
      outlookSignedIn: outlook.signedIn,
      outlookCanWrite: outlook.canDraft || outlook.canEvent
    })
  })

  ipcMain.handle(IPC.calendarToday, async (e, tz: unknown) => {
    assertMainWindow(e)
    if (getSettings().microsoftAuth === 'skipped') return { ok: false, error: SIGN_IN_TO_ENABLE }
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    if (denyIfLimited('graph-calendar')) return { ok: false, error: RATE_LIMIT_USER_MESSAGE }
    return calendarToday(typeof tz === 'string' ? tz : 'UTC')
  })

  // --- Recall (meeting history): read/delete ---
  const exportReceiptLogPath = (): string => join(app.getPath('userData'), 'export-receipts.jsonl')
  const exporter = createExportService({
    showSaveDialog: (options) => (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)),
    showMessageBox: showMessageBoxOnOverlay,
    receiptLogPath: exportReceiptLogPath
  })
  registerRecallIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    showMessageBox: showMessageBoxOnOverlay,
    exporter,
    downloadsPath: () => app.getPath('downloads'),
    backfillSpeakerNames
  })

  registerExportIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    exporter,
    receiptLogPath: exportReceiptLogPath,
    downloadsPath: () => app.getPath('downloads'),
    userDataPath: () => app.getPath('userData'),
    appInfo: () => ({
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged
    }),
    openPath: (path) => openUserPath(path, (target) => shell.openPath(target)),
    showItemInFolder: (path) => shell.showItemInFolder(path),
    audit: auditLog
  })

  registerDiscardSavedTranscriptIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    captureAuthSessionBoundary,
    authSessionGeneration,
    receipts: transcriptSaveReceipts,
    getSettings,
    resolveMeetingsFolder,
    safeMeetingBasename,
    recallRead,
    acquireGraphBuildFence,
    showMessageBox: showMessageBoxOnOverlay,
    deleteMeetingAtPath,
    auditLog,
    publishMeetingCard,
    warn: (message) => mainLog.warn(message),
    exciseDeletedMeeting,
    requestSourceRefresh
  })

  // --- Parakeet ASR engine ---
  // Parakeet (on-device, isolated utility process). Whisper stays the renderer default; these only run when the user
  // selects the Parakeet engine. All wrapped so a failure degrades to Whisper rather than breaking Listen.
  registerParakeetAssetsIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    modelReady: parakeetModelReady,
    addonError: () => peekParakeetHostFault(),
    ensureModel: ensureParakeetModel,
    publishProgress: (progress) => win?.webContents.send(IPC.parakeetProgress, progress)
  })
  ipcMain.handle(IPC.parakeetFeed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as { samples?: unknown; speaker?: unknown; startedAt?: unknown; preview?: unknown }
    if (!(p?.samples instanceof Float32Array)) return ''
    // Cap a single feed chunk generously above the renderer's real ~6s windows (WINDOW_SEC in listen.ts) at
    // 16kHz mono — every other renderer-supplied blob in this file is bounded the same way (debriefSave,
    // openMailDraft, McpArgValueSchema); without this a malicious/malfunctioning renderer could force a
    // synchronous decode of an arbitrarily large buffer and hang or OOM the whole app.
    if (p.samples.length > 16_000 * 30) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const preview = p.preview === true
    // A preview skips labeling. A cold helper or a model download must not hold a finished window.
    // Once the helper is warm, labeling still starts beside the decode and is awaited so echo can drop the line.
    const transcript = parakeetTranscribe(p.samples, {
      waitForVocabulary: false,
      ...(preview ? { preview: true } : {})
    })
    if (!speakerEmbeddingIsWarm()) prepareSpeakerIdentification()
    const speakerWarm = !preview && speakerEmbeddingIsWarm()
    const them = speakerWarm && p.speaker === 'them' ? labelThemAudio(p.samples, speakerKey, 'live') : null
    const operator = speakerWarm && p.speaker === 'you' ? observeOperatorAudio(p.samples, speakerKey) : null
    const text = await transcript
    if (them) {
      const label = await them
      // P2 echo defense: this window is the operator's OWN voice bleeding through the loopback —
      // drop the transcribed text rather than mislabel the operator's words as THEM.
      if (label?.echo) return { text: '', echo: true }
      const spoken = spokenSpeakerName(label)
      const name = personNameForMeeting(spoken, getSettings().profile, 'them')
      if (text && name) return { text, name }
    }
    if (operator) await operator
    if (p.speaker === 'you' && text) {
      const name = personNameForMeeting(null, getSettings().profile, 'you')
      if (name) return { text, name }
    }
    return { text }
  })

  // --- Apple Speech ASR engine (on-device via the mac-helper sidecar, opt-in, macOS only) ---
  // Mirrors the parakeet:feed handler exactly (same auth gate, same Float32 check, same cap, same
  // Speaker Intelligence ride-along) — appleSpeechTranscribe never throws (resolves '' on any failure),
  // so unlike parakeetTranscribe this needs no try/catch around the call itself.
  ipcMain.handle(IPC.appleSpeechFeed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as { samples?: unknown; speaker?: unknown; startedAt?: unknown }
    if (!(p?.samples instanceof Float32Array)) return ''
    // Same defensive cap as parakeetFeed — see its own comment for why.
    if (p.samples.length > 16_000 * 30) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    // Spoken-language hint (Settings → Audio) pins the recognizer locale; 'auto' keeps system locale.
    // A warm label still starts beside the decode and is awaited so echo can drop the line. A cold helper does not.
    const transcript = appleSpeechTranscribe(p.samples, appleSpeechLocale(getSettings().asrLanguage))
    if (!speakerEmbeddingIsWarm()) prepareSpeakerIdentification()
    const speakerWarm = speakerEmbeddingIsWarm()
    const them = speakerWarm && p.speaker === 'them' ? labelThemAudio(p.samples, speakerKey, 'live') : null
    const operator = speakerWarm && p.speaker === 'you' ? observeOperatorAudio(p.samples, speakerKey) : null
    const text = await transcript
    if (them) {
      const label = await them
      if (label?.echo) return { text: '', echo: true } // see parakeetFeed's identical echo-defense comment above
      const spoken = spokenSpeakerName(label)
      const name = personNameForMeeting(spoken, getSettings().profile, 'them')
      if (text && name) return { text, name }
    }
    if (operator) await operator
    if (p.speaker === 'you' && text) {
      const name = personNameForMeeting(null, getSettings().profile, 'you')
      if (name) return { text, name }
    }
    return { text }
  })

  // M2-0412: every on-device readiness decision consults the fleet policy's `localModel` entry.
  setLocalModelGate((modelId) => localModelAllowedByPolicy(getActiveModelPolicy(getSettings()), modelId))

  // --- Cloud STT live WebSocket (Nova-3 / Soniox): main holds Operator/CF credentials; the renderer streams PCM ---
  ipcMain.handle(IPC.cloudSttStart, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Not signed in', code: 'AUTH' }
    const p = (payload ?? {}) as {
      provider?: string
      asrLanguage?: string
      pinnedLang?: string | null
      profileName?: string
      meetingId?: string
      captureId?: string
    }
    const settings = getSettings()
    const profile = resolveEnterpriseLiveProfile(settings.enterpriseLive ?? {})
    // Provider authority is settings/profile only: the renderer cannot redirect live audio via `payload.provider`.
    // M2-0412: the fleet policy's `stt` entry narrows this at session start only; live sessions are never rewritten.
    const provider = resolveCloudSttStartProvider(getActiveModelPolicy(settings), profile, settings.cloudSttProvider)
    // An opaque capture id scopes delayed force-stops to its session; keep the bound modest (renderer IPC input).
    const captureId =
      typeof p.captureId === 'string' && p.captureId.length > 0 && p.captureId.length <= 128 ? p.captureId : undefined
    const owner: CloudSttIpcOwner = { webContentsId: e.sender.id, generation: ++cloudSttIpcGeneration, captureId }
    setCloudSttIpcOwner(owner)
    // A fresh start is an explicit replacement, not a graceful end of the prior capture.
    const result = await replaceCloudSttSessionIfCurrent({
      stop: () => stopCloudSttLive(),
      isCurrent: () => isCurrentCloudSttOwner(owner, e.sender),
      stale: () => ({ ok: false as const, error: 'Cloud speech session was replaced.', code: 'STALE' }),
      start: () =>
        startCloudSttLive(
          {
            provider,
            asrLanguage: p.asrLanguage ?? settings.asrLanguage,
            pinnedLang: p.pinnedLang,
            profile: { name: settings.profile?.name, role: settings.profile?.role },
            meetingId: p.meetingId,
            captureId,
            managedProfile: legacyDirectTokenGated(settings),
            cloudflareToken: readLegacyCloudflareToken(legacyDirectTokenGated(settings), () => getApiKey('cloudflare')),
            cloudflareBaseUrl: settings.cloudflareBaseUrl,
            cloudflareAccountId: settings.cloudflareAccountId,
            gatewayId: resolveCloudSttGatewayId(settings.cfAiGatewayId),
            sonioxApiKey: getSonioxApiKey() || null,
            egressAllowlist: getEgressAllowlist()
          },
          {
            onFinal: (line) => {
              if (!isCurrentCloudSttOwner(owner, e.sender)) return
              e.sender.send(IPC.cloudSttFinal, line)
            },
            onInterim: (channel, text) => {
              if (!isCurrentCloudSttOwner(owner, e.sender)) return
              e.sender.send(IPC.cloudSttInterim, { channel, text })
            },
            onError: (message, info) => {
              if (isCurrentCloudSttOwner(owner, e.sender)) e.sender.send(IPC.cloudSttError, { message, ...info })
            },
            onTrackRecovered: (channel) => {
              if (isCurrentCloudSttOwner(owner, e.sender)) e.sender.send(IPC.cloudSttTrackRecovered, { channel })
            }
          }
        )
    })
    if (!result.ok && cloudSttIpcOwner === owner) {
      setCloudSttIpcOwner(null)
    }
    return cloudSttStartAcknowledgement(result, provider)
  })
  ipcMain.handle(IPC.cloudSttStop, async (e, payload: unknown) => {
    assertMainWindow(e)
    const owner = cloudSttIpcOwner
    if (!owner || !isCurrentCloudSttOwner(owner, e.sender)) return { timedOut: false }
    const p = (payload ?? {}) as { force?: unknown; captureId?: unknown }
    // A stale renderer continuation must never stop a newer cloud session in the same window. Legacy
    // unscoped stops remain accepted only for a legacy owner that was started without an identity.
    if (!cloudSttRequestBelongsToOwner(owner.captureId, p.captureId)) return { timedOut: false }
    const force = p.force === true
    const result = await stopCloudSttLive({ graceful: !force, timeoutMs: 5_000 })
    if (cloudSttIpcOwner === owner) {
      setCloudSttIpcOwner(null)
    }
    return result
  })
  ipcMain.handle(IPC.cloudSttPush, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    const owner = cloudSttIpcOwner
    if (!owner || !isCurrentCloudSttOwner(owner, e.sender)) return
    const p = payload as { samples?: unknown; speaker?: unknown; captureId?: unknown }
    if (!cloudSttRequestBelongsToOwner(owner.captureId, p?.captureId)) return
    if (!takeHotPath('asr-feed')) return
    if (!(p?.samples instanceof Float32Array)) return
    if (p.samples.length > 16_000 * 30) return
    if (p.speaker !== 'you' && p.speaker !== 'them') return
    pushCloudSttPcm(p.speaker, p.samples)
  })
  ipcMain.handle(IPC.cloudSttUpdateLang, (e, payload: unknown) => {
    assertMainWindow(e)
    const owner = cloudSttIpcOwner
    if (!owner || !isCurrentCloudSttOwner(owner, e.sender)) return
    const p = (payload ?? {}) as { asrLanguage?: string; pinnedLang?: string | null; captureId?: unknown }
    if (!cloudSttRequestBelongsToOwner(owner.captureId, p.captureId)) return
    updateCloudSttLiveLanguage(p.asrLanguage, p.pinnedLang)
  })
  ipcMain.handle(IPC.cloudSttSetSonioxKey, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { hasKeys: hasKeysMap() }
    const key =
      typeof payload === 'string'
        ? payload
        : typeof (payload as { key?: unknown })?.key === 'string'
          ? (payload as { key: string }).key
          : ''
    setSonioxApiKey(key)
    auditLog(key.trim() ? 'key.set' : 'key.removed', { provider: 'soniox' })
    return { hasKeys: hasKeysMap() }
  })
  ipcMain.handle(IPC.cloudSttClearSonioxKey, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { hasKeys: hasKeysMap() }
    clearSonioxApiKey()
    auditLog('key.removed', { provider: 'soniox' })
    return { hasKeys: hasKeysMap() }
  })

  // Speaker Intelligence (SPEAKER-INTELLIGENCE-PLAN §3) — the Whisper engine's speaker-embedding tap.
  // Whisper runs entirely in a renderer Worker with no main-process round trip of its own (unlike
  // Parakeet/Apple, which already ride the label along on parakeetFeed/appleSpeechFeed above), so
  // listen.ts's Whisper commitLine path calls this separately, after the fact, with the SAME window's
  // audio the worker just transcribed — fire-and-forget, best-effort, never blocking the live decode.
  ipcMain.handle(IPC.speakerEmbed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return {}
    const p = payload as { samples?: unknown; speaker?: unknown; startedAt?: unknown }
    if (!(p?.samples instanceof Float32Array)) return {}
    // Same defensive cap as parakeetFeed — see its own comment for why.
    if (p.samples.length > 16_000 * 30) return {}
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    if (p.speaker === 'them') {
      const label = await labelThemAudio(p.samples, speakerKey, 'live')
      // Echo bleed: Whisper already committed the line — return echo:true so the renderer can drop it.
      if (label?.echo) return { echo: true as const }
      const spoken = spokenSpeakerName(label)
      const name = personNameForMeeting(spoken, getSettings().profile, 'them')
      if (name) return { name }
    } else if (p.speaker === 'you') {
      await observeOperatorAudio(p.samples, speakerKey)
      const name = personNameForMeeting(null, getSettings().profile, 'you')
      if (name) return { name }
    }
    return {}
  })

  // --- Métis Local (on-device LLM): model readiness metadata ---
  // Paths stay in main; the renderer only learns whether the weights are usable, and — since they are
  // fetched on first run rather than shipped — whether that fetch is running, failed, or never started
  // (MQA-187). Folded into this one channel deliberately: no second push channel to keep in sync, and
  // nothing new crosses the boundary beyond a status word and a fraction.
  ipcMain.handle(IPC.localModelsList, (e) => {
    if (isRecentlyRetiredOverlaySender(e)) return []
    assertMainWindow(e)
    return listLocalModels(localModelDownloadState())
  })
  // MQA-247: the high-accuracy transcription model. Same shape as the LLM weights above — paths stay in
  // main, the renderer learns only readiness, a status word and a fraction. Fetch is EXPLICIT. 1.61 GB is not a
  // transfer to begin on someone's behalf, and the bundled floor
  // model already works, so nothing here runs on a timer or on first import. The user asks.
  ipcMain.handle(IPC.asrModelState, async (e) => {
    assertMainWindow(e)
    return asrImportModelState()
  })
  registerOptionalModelProvisioningIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    ensureLocalModel: (modelId, authorized, validateCurrent) => ensureLocalModel(modelId, authorized, validateCurrent),
    captureActive: captureActiveForDownloads,
    captureIdentity: () => `capture:${speechPackCaptureRevision}`,
    localModelIdentity: getLocalModelProvisioningIdentity,
    currentModelPolicyIdentity: () => getSpeechPolicyAuthorityStatus(getSettings()).identity,
    refreshScreenPreprocess,
    logProvisioningFailure: (error) => mainLog.warn('[localModels:ensure] provisioning failed:', error),
    auditAsrTransfer: () => auditLog('asr.model.fetch_requested', { bytes: asrModelBytes() })
  })
  ipcMain.handle(IPC.asrModelRemove, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false }
    removeHighTierAsrModel()
    auditLog('asr.model.removed', {})
    return { ok: true }
  })

  // Live-meeting pre-warm (PLAN.md §4.4): a debounced transcript tail from the renderer's
  // instant-suggestions effect, fire-and-forget, so the sidecar's per-slot KV cache stays hot between
  // real suggest requests. Best-effort by design — NEVER throws to the renderer; a failed prewarm just
  // means the next real suggest pays full cost (same fallback local-runtime.ts's own prewarm() already
  // assumes). No audit event: this isn't a new lifecycle transition, and ensureLocalRuntimeStarted already
  // routes through local-runtime.ts's own start()/audit calls when it actually spins the sidecar up.
  ipcMain.handle(IPC.localPrewarm, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    const parsed = LocalPrewarmPayloadSchema.safeParse(payload)
    if (!parsed.success) return
    const s = getSettings()
    // publicSettings().providerReady is the same "can a cloud/CLI provider actually answer" test the ask
    // path uses — when it is false, local is what will serve the next suggest, so it is worth warming.
    const purpose = parsed.data.purpose ?? 'suggest'
    const text = prewarmText(parsed.data, { registry: owners.meetingContexts, frame: e.senderFrame })
    if (!text) return
    if (
      !speculativeLocalWorkAllowed() ||
      !localPrewarmEligible(s, getAllowedProviders(), publicSettings().providerReady, undefined, purpose)
    )
      return
    // Warm the EXACT [system, user] prefix a real suggest sends (F4), built by the same helper (llm/prewarm.ts) a
    // unit test cross-checks. prewarmLocal (llm/local.ts) is engine-aware: it warms whichever engine
    // pickLocalEngine would give the next real suggest (fm serve on macOS 27+, llama-server otherwise).
    const warmFailed = (err: unknown): void =>
      mainLog.warn('[local-prewarm] failed', err instanceof Error ? err.message : String(err))
    if (purpose === 'summary') {
      // M2-0430: the Stop-time warm targets the summary slot with the recap's own prefix, so the recap
      // that follows the drain starts on a loaded model instead of queueing behind a cold start.
      const summaryMessages = buildPrewarmMessages(text, s, 'summary')
      void prewarmLocal(s.localLlm.modelId, summaryMessages, speculativeLocalWorkAllowed, 'summary').catch(warmFailed)
      return
    }
    void prewarmLocal(s.localLlm.modelId, buildPrewarmMessages(text, s), speculativeLocalWorkAllowed).catch(warmFailed)
  })
  registerWriteupIpc(assertMainWindow)

  // --- Screen capture ---
  ipcMain.handle(IPC.captureScreen, async (event, rawScope?: unknown) => {
    assertMainWindow(event)
    if (!requireAuth()) throw new Error('Not signed in.')
    if (!takeHotPath('capture-screen')) throw new Error('Could not capture the screen.')
    return getScreenshot(undefined, ScreenScopeSchema.parse(rawScope ?? { kind: 'display' })).then(ocrCapture.strip)
  })
  // Pre-warm: prime the cache + spin up the OS capture pipeline so the next real vision ask is instant.
  ipcMain.handle(IPC.prewarmCapture, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    prewarmCapture()
  })
  // Screen-ask fast-path: hand the renderer the freshest on-device screen description (or null). Non-null
  // lets askScreen skip the capture entirely and route a mode:'answer' ask that main grounds from its OWN
  // cache. The description text is re-derived by main at ask time — the renderer only learns it exists.
  ipcMain.handle(IPC.screenContext, (e): ScreenContextResult => {
    assertMainWindow(e)
    if (!requireAuth()) return null
    return screenPreprocess.currentFreshContext()
  })

  // --- Ask / LLM streaming ---
  // Fresh-question boundary state (module scope, shared with IPC.listeningState / IPC.askResetContext). A plain
  // question OUTSIDE a live meeting must not inherit the previous Q&A, which rode in TWO carriers: the renderer's
  // history array and the server-side Dust conversation (reused up to 2h). Enforced at this single ask choke point.
  const askTurns = createAskTurns({
    send: (channel, payload) => win?.webContents.send(channel, payload),
    streams,
    metrics: askMetrics,
    observe: conversation.observeAsk(spokenRepliesWiring.runtime.observeAsk),
    quietAction: quietActionForAsk
  })
  conversation.bindAskTurns(askTurns)
  ipcMain.handle(IPC.askStart, async (e, raw) => {
    assertMainWindow(e)
    const id = raw && typeof raw === 'object' && 'id' in (raw as object) ? String((raw as { id: unknown }).id) : ''
    if (!requireAuth()) {
      win?.webContents.send(IPC.streamError, {
        id,
        message: 'Sign in with your Mantu account to use Métis.'
      })
      return
    }
    const failAskStart = (err: unknown): void => askTurns.fail(id, askStartFailureMessage(err))
    try {
      const req = AskStartSchema.parse(raw)
      askTiming.start(req.id, req.mode)
      if (!conversation.authorizeAsk(e, req)) return askTurns.fail(req.id, 'Could not start the answer.')
      // Brain context is main-only: clear renderer input first so no replay or fact-check smuggles stale context.
      req.brainContext = undefined
      const contextGate = createAskContextGate()
      const brain = createBrainContextDispatch({
        getSettings,
        currentOwner: currentBrainContextOwner,
        req,
        streams,
        onError: failAskStart,
        gate: contextGate,
        onRefused: (message) => askTurns.fail(req.id, message),
        onApplied: (text, sources) => contextGrants?.manifests.setMemory(req.id, text, sources),
        research: { question: contextGate.researchQuestion, gather: owners.research.gather, skip: privateViewOn }
      })
      // MQA-182: Private View means Métis does not look at OR SEND your screen, and an already-captured frame is
      // still your screen. Retry / "Go deeper" replay the last vision request (state.ts lastReqRef) and used to
      // reach the provider minutes after the switch flipped, so every frame-sending path re-checks at SEND time;
      // this handler is the trust boundary. Keyed on the payload, not the mode: an image may ride any mode.
      if (req.image && privateViewOn()) {
        auditLog('capture.blocked', { reason: 'private_view', at: 'ask' })
        conversation.failAsk(req.id)
        win?.webContents.send(IPC.streamError, { id: req.id, message: PRIVATE_VIEW_BLOCKED_MESSAGE })
        return
      }
      // G16: a frame captured before access to the screen was withdrawn (sign-out, lock, a revoked grant, the
      // session ending) is not sent either, even when the renderer kept it for a Retry.
      if (req.image) {
        const verdict = screenObservation.checkSend(req.image)
        if (!verdict.ok) {
          auditLog('capture.dropped', { reason: 'stale_generation', at: 'ask' })
          conversation.failAsk(req.id)
          win?.webContents.send(IPC.streamError, { id: req.id, message: verdict.message })
          return
        }
      }
      // PLAN.md P2.2b #2: recap generation is Operator-gated (a Métis Light seat's license may not
      // include it). Only mode:'recap' is checked here — answer/vision/suggest/summary stay ungated by
      // this call, and an unconfigured seat is never gated at all (operatorGate's own contract).
      if (req.mode === 'recap') {
        const gate = operatorGate('recap')
        if (!gate.allowed) {
          auditLog('operator.gate.blocked', { feature: 'recap' })
          conversation.failAsk(req.id)
          win?.webContents.send(IPC.streamError, { id: req.id, message: gate.reason || 'Recap is not available.' })
          return
        }
      }
      let s = getSettings()
      // Ask caveman register: `/caveman lite|full|ultra…`, "stop caveman", "normal mode".
      // Persist in the existing settings store, strip the command from the question the model sees.
      if ((req.mode === 'answer' || req.mode === 'vision') && req.kind !== 'factcheck') {
        const caveman = applyCaveman(req.prompt, s.askCaveman)
        if (caveman.changed) s = setSettings({ askCaveman: caveman.next })
        req.prompt = caveman.visiblePrompt
        if (caveman.changed && !req.prompt.trim() && !req.image && !req.wantsScreenContext) {
          conversation.failAsk(req.id)
          win?.webContents.send(IPC.streamDone, { id: req.id })
          return
        }
      }
      // Fresh-question boundary (see the state block above): a plain interactive ask outside a live meeting
      // starts clean unless the user opted into follow-up memory (expires after ASK_MEMORY_IDLE_MS idle).
      // Pinned/cascaded requests and mid-meeting asks keep their continuity; other modes carried no chat history.
      const listeningActive = isMeetingListening()
      if (
        (req.mode === 'answer' || req.mode === 'vision') &&
        !req.agentOverride &&
        !req.providerOverride &&
        !listeningActive
      ) {
        if (!followUpMemoryContinues() || !s.askFollowUpMemory || Date.now() - lastPlainAskAt > ASK_MEMORY_IDLE_MS) {
          req.history = []
          resetDustConversation()
        }
        lastPlainAskAt = Date.now()
      }
      // Conversation context is main-derived: the transcript comes from the SessionContext snapshot of main's ledger,
      // redacted there when s.redactSensitive (never the typed prompt, never the saved meeting file).
      const manifest = createManifestCollector()
      const contextRefusal = applyAskContext(
        req,
        {
          registry: owners.meetingContexts,
          frame: e.senderFrame,
          redact: s.redactSensitive,
          manifest,
          ownerId: ownerSessionLifecycle.current()?.currentOwnerKey() ?? null
        },
        contextGate
      )
      if (contextRefusal) conversation.failAsk(req.id)
      if (contextRefusal) return void win?.webContents.send(IPC.streamError, { id: req.id, message: contextRefusal })
      // G14: a live-meeting ask takes its turn on the meeting's SessionQueue; `turn.send` drops stale output.
      const turn = await askTurns.begin({ id: req.id, mode: req.mode, handle: contextGate.handle(), ask: req })
      if (!turn) return
      if (answerInstantly(req, turn, s)) return
      // screenContext is a MAIN-ONLY field (like brainContext): never trust a value the renderer sent. Clear
      // it unconditionally after parse, then set it below strictly from main's own on-device screen cache.
      req.screenContext = undefined
      // req.redactPrompt marks a prompt that is itself transcript-derived rather than user-typed (e.g. the fact-check
      // fallback): redact it too. Typed-claim asks never set it, so typed prompts are untouched.
      if (s.redactSensitive && req.redactPrompt) req.prompt = redactSecrets(req.prompt)
      // Overlap local sidecar start with the brain stamp below — when local will serve (or hedge),
      // kicking ensure NOW hides cold-load behind Receipt Mode work instead of serializing after it. This
      // overlap remains optional and defers under import pressure; the later user-requested route is ungated.
      if (
        speculativeLocalWorkAllowed() &&
        localPrewarmEligible(s, getAllowedProviders(), publicSettings().providerReady)
      ) {
        void ensureLocalRuntimeStarted(s.localLlm.modelId, req.mode === 'vision', speculativeLocalWorkAllowed).catch(
          (err) => mainLog.warn('[local] early ensure failed', err instanceof Error ? err.message : String(err))
        )
      }
      // Receipt Mode: ground a typed answer in the user's own past meetings. Match the brain against the question
      // (which already carries the live transcript tail) and inject the relevant, meeting-cited slice per-turn.
      // Answer mode only, never the latency-critical suggest line or the vision turn. Best-effort: a CLI answer
      // waits at most contextWaitCapMs. Excludes fact-check: personas.ts strips GROUNDING_RAIL for it (VERDICT-only).
      if (req.mode === 'answer' && req.kind !== 'factcheck') {
        let held: BrainContextOwner | undefined
        // The brain proofs are async; a cancel arriving meanwhile must still stop this ask before dispatch.
        const hold = brain.hold()
        try {
          const owner = (held = currentBrainContextOwner(s))
          const cli = !req.providerOverride && pickWorkingCliPrimary({ ...s, allowed: getAllowedProviders() })
          const proofs = (async () => {
            // No source proof here: a ready envelope is re-proved (records and sources) at every provider dispatch,
            // and a failed proof there omits the context exactly as an unavailable envelope does.
            const hit = await buildBrainContextWithSources(s, `${req.prompt}\n${req.transcript ?? ''}`)
            return createBrainContextEnvelope(owner, hit)
          })()
          const wait = contextWaitCapMs(cli ? 'cli' : '', req.mode) // also when local outranks the CLI: see its doc
          brain.set((await raceContextWait(proofs, wait)) ?? unavailableBrainContextEnvelope(owner))
        } catch (err) {
          if (held) brain.set(unavailableBrainContextEnvelope(held))
          console.warn('[brain] context assembly failed', err)
        }
        if (hold.release()) return
      }
      // Screen fast-path (M13, MQA-009, MQA-180): main's own cached description; the manifest names it ambient.
      let screenGrounded = applyAmbientScreenContext(req, {
        fresh: () => screenPreprocess.currentFreshContext(),
        redact: s.redactSensitive,
        log: (message) => mainLog.warn(message)
      }) || (await ocrCapture.followUp(req, { redact: s.redactSensitive, blocked: privateViewOn() }))
      // A screenshot is read here, on device, before any provider is chosen. Private View and a withdrawn
      // screen grant skip the read. No OCR engine drops the frame and says so; it is not handed to Dust.
      if (req.mode === 'vision' && req.image) {
        const frame = req.image
        if (privateViewOn()) {
          req.image = undefined
          ocrCapture.forget()
          auditLog('capture.blocked', { reason: 'private_view', at: 'ask-ocr' })
          conversation.failAsk(req.id)
          win?.webContents.send(IPC.streamError, { id: req.id, message: PRIVATE_VIEW_BLOCKED_MESSAGE })
          return
        }
        const verdict = screenObservation.checkSend(frame)
        if (!verdict.ok) {
          req.image = undefined
          ocrCapture.forget()
          auditLog('capture.dropped', { reason: 'stale_generation', at: 'ask-ocr' })
          conversation.failAsk(req.id)
          win?.webContents.send(IPC.streamError, { id: req.id, message: verdict.message })
          return
        }
        const grounded = await ocrCapture.groundAsk(req, s.redactSensitive)
        if (grounded !== 'grounded') {
          req.image = undefined
          if (grounded === 'no-engine') ocrCapture.forget()
          conversation.failAsk(req.id)
          win?.webContents.send(IPC.streamError, {
            id: req.id,
            message: grounded === 'no-engine' ? SCREEN_READER_ABSENT : NO_SCREEN_TEXT_MESSAGE
          })
          return
        }
        screenGrounded = true
      }
      // G46: explicit snapshot and granted documents join the prompt as data; the turn's manifest is recorded (no capture).
      const sent = req.image ? screenObservation.checkSend(req.image) : null
      const prepared = contextGrants?.runtime.prepareTurn(req, manifest.entries(), {
        redact: s.redactSensitive ? redactSecrets : undefined,
        imageSourceId: sent?.ok ? sent.identity?.sourceId : undefined
      })
      if (await brain.held(prepared)) return // a cancel or sign-out during the preparation still stops this ask
      // M2-0412: the fleet model policy narrows the org allowlist for ask/chat; CLI providers and 'local'
      // are governed by their own connect/routing toggles and never narrowed.
      const allowed = narrowAllowedForCapability(s, getAllowedProviders(), 'askChat', [...CLI_PROVIDER_IDS, 'local'])
      // G29: the capability, cost and deadline router picks the tier and whether the on-device model goes first, and
      // refuses (with copy) what nothing may serve. Hedge, failover order and Private View read its result unchanged.
      const orgAllowed = getAllowedProviders()
      const route = planAsk({ req, settings: s, allowed, orgAllowed, policy: getActiveModelPolicy(s) })
      if (route.unavailable) return askTurns.fail(req.id, route.unavailable)
      // Screen-vision capability: static per provider (PROVIDERS[p].vision), except Dust, whose selected agent decides.
      const providerVisionOk = (p: ProviderId): boolean => {
        if (p === 'dust') return dustSelectedAgentVision(s.providerModels['dust'])
        if (!getApiKey(p) && operatorFundedProviders().includes(p)) {
          return !!operatorVisionModel(
            p,
            resolveModelTier(p, s.providerModels, s.providerModelsThinking, route.tier, s.providerModelsDeep)
          )
        }
        return PROVIDERS[p].vision
      }

      // MQA-228: advice names only an allowed, ready (connected or funded) vision-capable provider; with none, company AI. See vision-advice.ts.
      const visionSwitchAdvice = (blocked: ProviderId): string =>
        visionAdviceText({
          blocked,
          candidates: (Object.keys(PROVIDERS) as ProviderId[]).filter(
            (p) => p !== 'local' && providerVisionOk(p) && (!allowed || allowed.includes(p))
          ),
          isReady: (p) =>
            PROVIDERS[p as ProviderId].kind === 'cli'
              ? !!s.cliConnected[p as ProviderId]
              : getApiKey(p as ProviderId).length > 0 || operatorFundedProviders().includes(p as ProviderId),
          restricted: !!allowed,
          label: (p) => PROVIDERS[p as ProviderId].label
        })

      // Pick the next eligible keyed provider not yet tried — the waterfall target when the primary (e.g.
      // Dust) can't answer. Pure (no side effect) so the retry gate can cheaply ask "is there anywhere to
      // fall over to?" before deciding how long to keep retrying a dead primary.
      const pickFailover = (tried: ProviderId[], preferFree = false): ProviderId | null => {
        // A request pinned to a specific Dust agent (Spotlight Ref) has NO valid failover target — no other
        // provider hosts that managed agent, so falling over would silently answer from the active generic
        // provider (e.g. Kimi) with a reply that never touched the agent. Returning null here suppresses
        // failover at BOTH seams that consult pickFailover (the retry-budget sizing and the pre-token
        // failover line), letting the flow fall through to the reconnect-Dust message instead.
        if (!allowCrossProviderFailover(req)) return null
        const tier = route.tier
        // MQA-269: a user-authored chain IS the priority. When present it replaces both sort keys —
        // providerPriority's CLI bucket-swap and preferFree's free-tier float — because both exist to GUESS
        // an order the user has now stated outright. Silently re-sorting a chain the user typed is the
        // failure mode this field exists to end; preferFree in particular would reorder it at exactly the
        // moment the order matters most (the primary just ran out). Providers not in the chain are appended
        // after it, still in declaration order — a chain is a preference, not an allowlist, so a key added
        // later remains a reachable backup without re-editing the chain.
        // Ids are filtered through PROVIDERS so a stale profile naming a retired provider cannot crash, and
        // deduped so a hand-edited settings file cannot make one provider eat two attempts.
        const userOrder = s.providerFallbackOrder.filter(
          (p, i, a) => p in PROVIDERS && a.indexOf(p) === i
        ) as ProviderId[]
        const all = Object.keys(PROVIDERS) as ProviderId[]
        // Candidate order (no chain) honors the CLI-vs-API priority: when 'cli', CLI-kind providers sort
        // first so a failover reaches for another local CLI before a metered API. V8's Array.sort is
        // stable, so equal-rank providers keep their PROVIDERS declaration order; 'api' (default) leaves
        // the order unchanged. `preferFree` (set when the primary just ran OUT of credit/tokens, gated on
        // resilience.preferFreeOnExhaustion) adds a secondary key that floats free-tier providers ahead of
        // paid ones — "prefer a free backup when the paid one is spent" — without touching the normal order.
        const order = userOrder.length
          ? [...userOrder, ...all.filter((p) => !userOrder.includes(p))]
          : all.slice().sort((a, b) => {
              const cliRank =
                s.providerPriority === 'cli'
                  ? (PROVIDERS[a].kind === 'cli' ? 0 : 1) - (PROVIDERS[b].kind === 'cli' ? 0 : 1)
                  : 0
              if (cliRank !== 0) return cliRank
              if (preferFree) return (PROVIDERS[a].freeTier ? 0 : 1) - (PROVIDERS[b].freeTier ? 0 : 1)
              return 0
            })
        const eligible = (p: ProviderId): boolean => {
          if (tried.includes(p)) return false
          // Dust is retrieval only. Never a general-chat failover unless this ask was pinned to Dust.
          if (isDustChatForbidden(p, req.providerOverride === 'dust')) return false
          // Métis Local: routingMode-aware primary eligibility (localPrimaryEligibleFor) so Routing mode
          // → Local can fail over / serve without per-mode useFor toggles. 'api' mode keeps local out of
          // the healthy mid-walk (fallback/floor still catch last-resort below). Out-of-scope modes
          // (answer/recap) stay ineligible here — same PLAN.md §4.3 both-gates contract.
          if (p === 'local') {
            if (resolveRoutingMode(s) === 'api') return false
            return localPrimaryEligibleFor(req, s, tier, allowed)
          }
          return (
            (!allowed || allowed.includes(p)) &&
            (PROVIDERS[p].kind === 'cli'
              ? !!s.cliConnected[p]
              : getApiKey(p).length > 0 || operatorFundedProviders().includes(p)) &&
            // A provider whose endpoint the USER supplies (Custom, Cloudflare's operator Worker) is only a
            // candidate once it actually has one. Cloudflare ships a default model, so without this check a
            // key alone would make it eligible and the walk would hand the request to streamOpenAI with no
            // baseURL — where the SDK's own default is api.openai.com. Failing the candidate here keeps the
            // walk moving to a provider that CAN answer instead of burning the attempt on a guard error.
            ((!getApiKey(p) && operatorFundedProviders().includes(p)) ||
              !requiresUserBaseUrl(p) ||
              !!providerBaseUrl(p, s)) &&
            (req.mode !== 'vision' || providerVisionOk(p)) &&
            // CLI providers (e.g. codex-cli) may have no configured model at all — attempt() below
            // already exempts kind==='cli' from the "no model" ineligibility check (the CLI just uses
            // its own default), so a failover candidate must be exempted the same way or a fully
            // default-configured CLI provider can never be selected.
            (PROVIDERS[p].kind === 'cli' ||
              !!resolveModelTier(p, s.providerModels, s.providerModelsThinking, tier, s.providerModelsDeep))
          )
        }
        // Budget pre-emption (resilience.budgetPreempt): skip a provider whose live rate-limit headers say it
        // is about to 429 (usage-headroom.ts). Fail-open — unknown headroom never demotes — and folded into
        // the `healthy` filter ONLY, so a budget-blocked provider is still reachable as the last resort below.
        const budgetBlocked = (p: ProviderId): boolean => s.resilience.budgetPreempt && isBudgetExhausted(p)
        // OPERATOR.md order 2: the other connected CLI is next after last-clicked quota / rate limit.
        const cliNext = workingCliOrder({
          cliConnected: s.cliConnected,
          lastClickedCli: s.lastClickedCli,
          allowed
        }).find((p) => eligible(p) && !isCoolingDown(p) && !budgetBlocked(p))
        if (cliNext) return cliNext
        const fundedNext = operatorFundedProviders().find(
          (p) =>
            p in PROVIDERS &&
            eligible(p as ProviderId) &&
            !isCoolingDown(p as ProviderId) &&
            !budgetBlocked(p as ProviderId)
        )
        if (fundedNext) return fundedNext as ProviderId
        // MQA-003: prefer a provider whose credentials have NOT just been rejected and that has budget left.
        const healthy = order.find((p) => eligible(p) && !isCoolingDown(p) && !budgetBlocked(p))
        if (healthy) return healthy
        // MQA-113: the on-device fallback is preferred over a provider that is currently cooling down. The
        // first unhealthy provider is skipped above, but a SECOND (or Nth) simultaneously-cooling cloud
        // provider used to be returned by the old "?? order.find(eligible)" last resort — so every ask
        // re-walked a known-dead provider (deepseek down AND nvidia down → nvidia retried forever) instead
        // of going straight to local. Local is the honest next hop when all cloud is cooling.
        if (!tried.includes('local') && localFallbackEligibleFor(req, s, tier, allowed)) return 'local'
        // Near-last resort: a cooling cloud/CLI provider is still better than dead-ending with an error when
        // local cannot serve this request in-scope. A cooling provider is demoted, never removed — one
        // revoked key must not lock a user out of their only provider, and a rate-limit may recover mid-walk.
        const coolingResort = order.find(eligible)
        if (coolingResort) return coolingResort
        // The ABSOLUTE floor (the "worst case, no API needed" guarantee): on-device answers even an
        // out-of-scope mode (answer/recap) when literally nothing else can — every cloud/CLI route exhausted
        // or unconfigured, and the request is outside local's normal suggest/summary/vision scope. Dead last,
        // AFTER even a cooling cloud provider that might recover, so it never preempts a real answer.
        if (!tried.includes('local') && localAnswerFloorEligibleFor(req, s, allowed)) return 'local'
        return null
      }
      // F3 hedge: which race (if any) this call is part of, and which of its two legs it is (see hedge.ts's HedgeRace).
      type AttemptRace = { gate: HedgeRace; leg: HedgeLeg }
      // MQA-161: every provider the PRIMARY leg has actually reached, in order. A leg that fails over keeps its leg identity, so picking the backup against the id the primary STARTED on would let the hedge
      // race the provider the primary just moved to — pickFailover is pure, so with identical inputs it
      // returns exactly that provider: one ask, two byte-identical billed requests (prompt, transcript and,
      // on a vision ask, the whole screenshot), both sharing a single failure mode. The hedge exists to buy
      // provider diversity, so it must exclude the whole chain, not one id.
      const primaryChain: ProviderId[] = []

      // Find the next eligible keyed provider not yet tried and start it — for failover when the primary
      // can't answer (Dust down → your configured Claude/GPT key takes over). `preferFree` floats free-tier
      // backups ahead when the just-failed provider ran out of credit/tokens (resilience.preferFreeOnExhaustion).
      // `race`, when present, is forwarded unchanged — a hedged leg's own failover cascade stays part of the
      // SAME leg (see AttemptRace's doc comment on attempt() below).
      const failover = (tried: ProviderId[], preferFree = false, race?: AttemptRace): boolean => {
        const next = pickFailover(tried, preferFree)
        if (!next) return false
        // Wave 2 — record the hop for the one-shot UI chip (docs/PROVIDER-ROUTING-POLICY.md). Only fire
        // when we actually start a different provider; a no-op return above leaves the notice untouched.
        const from = tried.length ? tried[tried.length - 1]! : 'unknown'
        if (from !== next) {
          lastFailoverNotice = {
            from,
            to: next,
            at: Date.now(),
            reason: preferFree ? 'exhausted' : 'failover'
          }
          auditLog('provider.failover', { from, to: next, reason: lastFailoverNotice.reason })
        }
        attempt(next, tried, 0, race)
        return true
      }

      // Validate a provider, start the stream, and on a PRE-token (TTFT) failure retry the same provider
      // (transient errors) then fall over to the next one. `retryCount` tracks same-provider transient
      // retries; failover resets it (each provider gets its own retry budget).
      const MAX_TRANSIENT_RETRIES = 3
      // The longest a rate-limit Retry-After we will WAIT OUT in place during a live ask. Beyond this we fail
      // straight over to the backup rather than freezing the answer — the whole point of "always a backup".
      const MAX_ASK_RETRY_WAIT_MS = 12_000
      // F3 hedge (main/llm/hedge.ts): `race` is set ONLY when this whole request is being hedge-raced (see
      // the primary dispatch at the bottom of this handler). It rides through every recursive attempt() call
      // this closure makes — the same-provider retry timer AND every failover() call — so a hedged leg's
      // entire retry/failover cascade stays gated behind the SAME race the whole way down: once the other
      // leg wins, every handler below (onDelta/onDone/onError) checks race.gate.isLoser(race.leg) first and
      // silently returns, so a losing leg's own cascading retries can never reach the renderer.
      const attempt = (
        provider: ProviderId,
        attempted: ProviderId[],
        retryCount = 0,
        race?: AttemptRace,
        refreshed = false
      ): void => {
        if (race && race.gate.isLoser(race.leg)) return // a loser's pending retry/failover must not dispatch (D5-3)
        // Recorded on ENTRY, before any eligibility work: a provider the primary merely bounced off is still
        // one the hedge must not duplicate. It precedes the brain-context refresh so a proof in flight counts.
        if (race?.leg === 'primary' && !primaryChain.includes(provider)) primaryChain.push(provider)
        // Retries, failovers and hedged legs may start after an account/profile/context boundary changed.
        // Revalidate at every provider dispatch and fail closed by omitting anything no longer current. The
        // file proofs are async, so the attempt re-enters itself (`refreshed`) once they settle.
        const again = (): void => attempt(provider, attempted, retryCount, race, true)
        if (!refreshed) return brain.dispatch(race?.gate, again, contextWaitCapMs(PROVIDERS[provider].kind, req.mode))
        const def = PROVIDERS[provider]
        if (allowed && !allowed.includes(provider)) {
          auditLog('provider.blocked', { provider })
          if (attempted.length === 0) {
            // Name an actual next step, not just what's wrong: prefer an approved provider that's already
            // keyed/CLI-connected (so "switch to X" is immediately actionable), falling back to just naming
            // the first approved provider when none of them are configured yet.
            const approvedCandidates = allowed
              .filter((p) => p !== provider)
              .map((p) => ({ id: p as ProviderId, def: PROVIDERS[p as ProviderId] as ProviderDef | undefined }))
              .filter((c): c is { id: ProviderId; def: ProviderDef } => !!c.def)
            const readyApproved = approvedCandidates.find((c) =>
              c.def.kind === 'cli' ? !!s.cliConnected[c.id] : getApiKey(c.id).length > 0
            )
            const approvedLabel = (readyApproved ?? approvedCandidates[0])?.def.label
            // F3 hedge: this leg is out — only actually surface an error once EVERY leg of the race
            // (including a backup that hasn't started yet) is confirmed dead. See HedgeRace.markDead.
            if (!race || race.gate.markDead(race.leg) === 'surface') {
              turn.send(IPC.streamError, {
                id: req.id,
                message: approvedLabel
                  ? `${def.label} is not on your organization's approved provider list. Switch to ${approvedLabel} in Settings.`
                  : `${def.label} is not on your organization's approved provider list.`
              })
            }
          } else if (!failover(attempted.concat(provider), undefined, race)) {
            if (!race || race.gate.markDead(race.leg) === 'surface') {
              turn.send(IPC.streamError, { id: req.id, message: 'No approved provider could answer.' })
            }
          }
          return
        }
        // Métis Local is keyless: its per-session sidecar key lives only in local-runtime.ts memory, never
        // on disk (getApiKey('local') always resolves empty, by design — see store.ts's ENV_VAR entry).
        // Operator-funded providers are also keyless on the seat — the Worker holds the raw LLM key.
        const key = provider === 'local' ? localRuntime.sessionKey() : getApiKey(provider)
        const viaOperator =
          provider !== 'local' && def.kind !== 'cli' && !key && operatorFundedProviders().includes(provider)
        const operatorTransport = viaOperator ? operatorAskTransport(s) : null
        const tier = route.tier
        // Métis Local's "model" is the local-models.ts manifest id the sidecar loads — settings.localLlm.
        // modelId, NOT the generic per-provider tier resolution (which would otherwise fall back to
        // PROVIDERS.local.fastModel regardless of the installer-owned model selected in settings).
        let model =
          provider === 'local'
            ? s.localLlm.modelId
            : req.agentOverride && provider === 'dust'
              ? req.agentOverride
              : resolveModelTier(provider, s.providerModels, s.providerModelsThinking, tier, s.providerModelsDeep)
        if (viaOperator && provider === 'cloudflare') {
          model = portalFundedCloudflareModel(tier)
        }
        if (viaOperator && req.image) model = operatorVisionModel(provider, model) ?? model
        // Guardrail (per Tony): base is the fastest model, think and deep one tier up, never Opus here. The fleet
        // policy picks the model but the tier class holds (holdTierClass); Operator-funded asks keep the policy pick.
        model = applyInteractiveGuardrail(provider, tier, model)
        if (def.kind !== 'cli' && provider !== 'local') {
          model = holdTierClass(provider, tier, model, resolveManagedModel(s, 'askChat', provider, model), viaOperator)
        }
        // Dust interactive speed pin: think/deep Dust AGENTS run server-side orchestration before their
        // first token (measured 6.6-28.3s TTFT vs ~2.6s for the base agent) — unusable mid-conversation.
        // Suggest/vision and base-tier chat use the base agent; think/deep chat, recaps, summaries, background
        // jobs, and explicit agentOverride (Spotlight Ref) keep the think/deep agents where depth > speed.
        if (provider === 'dust' && pinsDustBaseAgent({ mode: req.mode, tier, agentOverride: req.agentOverride })) {
          model = (s.providerModels['dust'] || '').trim() || model
        }
        // Where this attempt will actually send the request: the user's endpoint for the providers that
        // require one (Custom, Cloudflare's operator Worker), the user's Dust region, else the registry's
        // built-in. Resolved BEFORE the eligibility chain because a missing user endpoint is an eligibility
        // failure, not a stream failure.
        const baseURL = providerBaseUrl(provider, s)
        // Métis Local: accept localPrimaryEligibleFor (routingMode-aware) plus the unchanged fallback/floor
        // nets. Opted-in vision stays local at every tier so prompt complexity cannot silently turn a
        // screenshot into a cloud upload.
        const ineligibleBase =
          provider === 'local'
            ? localPrimaryEligibleFor(req, s, tier, allowed) ||
              localFallbackEligibleFor(req, s, tier, allowed) ||
              // The answer-mode floor: pickFailover routes here when every cloud/CLI route is exhausted for an
              // out-of-scope mode (answer/recap). attempt() must accept it too, or the floor pickFailover
              // offered would be bounced right back with the "uses your cloud provider" message.
              localAnswerFloorEligibleFor(req, s, allowed)
              ? ''
              : localVisionRequired
                ? 'Métis could not process this screenshot on this device. Nothing was sent to a cloud provider. Open Settings → AI and connect a provider that can read images.'
                : 'Métis Local handles live suggestions, summaries and screenshots — this request type uses your cloud provider.'
            : def.kind === 'cli' && !s.cliConnected[provider]
              ? `${def.label} is not connected. Open Settings → AI to set it up.`
              : viaOperator && !operatorTransport
                ? 'Operator is not reachable. Check Operator URL in Settings.'
                : def.kind !== 'cli' && !key && !viaOperator
                  ? `No API key for ${def.label}. Open Settings (gear) and add it.`
                  : def.kind !== 'cli' && !model
                    ? provider === 'dust'
                      ? `No ${tier === 'think' ? 'thinking' : 'base'} Dust agent set. Open Settings → AI and pick your agents.`
                      : `No model set for ${def.label}. Pick a model in Settings.`
                    : // Endpoint-is-yours providers (Custom, Cloudflare's operator-deployed Worker) cannot be
                      // reached without a URL. Say so HERE, where the message is actionable and the flow can
                      // still fail over, rather than letting streamOpenAI's own guard surface it mid-stream.
                      !viaOperator && def.kind !== 'cli' && requiresUserBaseUrl(provider) && !baseURL
                      ? `No endpoint URL set for ${def.label}. Open Settings → AI and add it.`
                      : req.mode === 'vision' && !providerVisionOk(provider)
                        ? `${def.label} can't read screenshots. ${visionSwitchAdvice(provider)}`
                        : provider === 'dust' && !s.dustWorkspaceId
                          ? 'Add your Dust workspace ID in Settings → AI, under Dust CLI.'
                          : ''
        // A provider known to be capped (usage limit or credit, reset on record) is never asked again until the reset.
        const ineligible = (provider !== 'local' && cappedNotice(provider, def.label)) || ineligibleBase
        if (ineligible) {
          // Vision turn, but the active provider can't read images (e.g. Dust agents). Transparently fail
          // over to a configured vision-capable provider (Claude/GPT) so a user who captured their screen
          // still gets an answer — `failover` only picks a provider that has both a key and a model. Surface
          // the error only when NO vision-capable provider is set up.
          const visionGap = req.mode === 'vision' && !providerVisionOk(provider)
          if (visionGap && failover(attempted.concat(provider), undefined, race)) return
          if (attempted.length === 0) {
            // Zero-config safety net (localLlm.fallback): the very FIRST provider can't even start — no
            // key, CLI not connected, Dust half-configured. Historically this surfaced the setup error
            // immediately (no failover on a first-attempt ineligibility, unlike runtime failures). With a
            // provisioned on-device model and fallback on, answer the in-scope ask locally instead: a
            // fresh zero-API-key install gets a working assistant, and Settings still shows the real
            // setup state. Out-of-scope modes (answer/recap) fail exactly as before —
            // localFallbackEligibleFor enforces the same v1 mode scope as every other local gate.
            // allowCrossProviderFailover: a request pinned to one managed Dust agent (agentOverride) has
            // no honest substitute — same suppression pickFailover applies at the other two seams. Today's
            // sole agentOverride caller uses mode:'answer' (out of local scope anyway), but the pinned
            // contract must hold at THIS seam by construction, not by coincidence of that caller's mode.
            if (
              provider !== 'local' &&
              allowCrossProviderFailover(req) &&
              localFallbackEligibleFor(req, s, tier, allowed)
            ) {
              attempt('local', attempted.concat(provider), 0, race)
              return
            }
            // Out-of-scope modes (answer, recap) used to stop right here and surface "No API key for X.
            // Open Settings (gear) and add it." — even with a provisioned on-device model and the safety
            // net on. That is the single most common thing anyone asks Métis (type a question), so a user
            // who had deliberately turned the local model ON and added no key was told the app could not
            // answer, while the model that could sat idle on their disk. The absolute floor
            // (localAnswerFloorEligibleFor) exists precisely for this case and attempt()'s own eligibility
            // chain above already accepts it — only this seam never offered it.
            //
            // Routed through failover() rather than jumping straight to 'local' so the floor keeps its
            // rank: pickFailover places it DEAD LAST, after every keyed provider and even a cooling one,
            // so a user whose ACTIVE provider is merely misconfigured still gets their other key (or the
            // actionable setup error), not a silently weaker on-device answer. Gated on the floor being
            // genuinely available so an install without local behaves exactly as it did before.
            if (
              provider !== 'local' &&
              allowCrossProviderFailover(req) &&
              localAnswerFloorEligibleFor(req, s, allowed) &&
              failover(attempted.concat(provider), undefined, race)
            ) {
              return
            }
            if (!race || race.gate.markDead(race.leg) === 'surface') {
              turn.send(IPC.streamError, { id: req.id, message: ineligible })
            }
          } else if (!failover(attempted.concat(provider), undefined, race)) {
            if (!race || race.gate.markDead(race.leg) === 'surface') {
              turn.send(IPC.streamError, { id: req.id, message: ineligible })
            }
          }
          return
        }
        auditLog('provider.request', { provider, model, mode: req.mode, tier, retry: attempted.length > 0 })
        // Tell the waiting UI WHO is answering ("Asking your Dust agent…") — re-sent on retry/failover so
        // the display follows the live attempt. Metadata only (provider id + tier), never the model/agent id.
        // A leg that has already lost the race says nothing: its announcement would overwrite the winner's.
        if (!race || !race.gate.isLoser(race.leg)) {
          turn.send(IPC.streamMeta, { id: req.id, provider, tier, usedScreen: screenGrounded })
        }
        // Per-tier idle budget: a live suggest gives up fast to stay real-time; recaps + deep answers get the
        // full headroom. Bounds time-to-first-token and triggers failover when a provider stalls before a token.
        const baseIdleMs =
          req.mode === 'suggest'
            ? 15_000
            : req.mode === 'recap' || req.mode === 'summary'
              ? 120_000
              : tier === 'deep'
                ? 120_000
                : tier === 'think'
                  ? 90_000
                  : req.mode === 'vision'
                    ? 60_000
                    : 45_000
        // Each failover attempt re-derives a fresh, full idle budget with no shared cross-provider deadline —
        // on a silent-drop offline network (captive portal / dead-gateway WiFi that accepts the connection
        // then black-holes packets) that compounds into N x the base budget of blank spinner before the user
        // sees any error. Retries (attempted.length > 0) get a much shorter cap: a healthy provider still
        // answers well inside it, while a silent-drop network surfaces the "Connection error." in seconds.
        // MQA-037: the cap is a NETWORK diagnostic, so it must never apply to Métis Local — a 127.0.0.1
        // sidecar cannot be a silent-drop victim, and the zero-config safety net always reaches it with
        // attempted.length >= 1 (the preceding step was an in-memory config check that never opened a
        // socket). Without this exemption a warm-sidecar summary/vision fallback got 20s of prefill budget
        // for the same work the identical useFor-driven request gets 120s/60s for, and local has no
        // failover to rescue it.
        const RETRY_IDLE_CAP_MS = 20_000
        // MQA-006: a COLD Métis Local request must first load ~730 MB of GGUF weights off disk before it can
        // emit a token — routinely longer than the 15s suggest budget and longer than the retry cap, so the
        // first on-device answer after launch (exactly what a zero-API-key install gets) died with "Stream
        // timed out" while the model was still loading correctly. The floor applies only while the sidecar
        // is not yet running: once warm, local is fast and keeps the normal, tighter budgets. This is a
        // load allowance, not a licence to hang — a genuinely stuck sidecar still aborts, just later.
        const LOCAL_COLD_START_IDLE_MS = 90_000
        const localColdStart = provider === 'local' && !localRuntime.isRunning()
        const idleMs = localColdStart
          ? Math.max(baseIdleMs, LOCAL_COLD_START_IDLE_MS)
          : attempted.length > 0 && provider !== 'local'
            ? Math.min(baseIdleMs, RETRY_IDLE_CAP_MS)
            : baseIdleMs
        const startedAt = Date.now()
        let gotToken = false
        let ttftMs: number | undefined
        // Strips a reasoning model's inline <think>…</think> out of the answer stream (llm/think-strip.ts).
        // One per attempt: each leg/retry is its own stream, and the stripper carries position state.
        // Sitting here rather than in a provider strategy is the point — every provider funnels through
        // this one onDelta, so the guarantee holds for cloud, CLI, Dust, a custom endpoint and on-device
        // alike, instead of being re-implemented per strategy and drifting.
        const think = new ThinkStripper()
        // Every visible token goes through here. `gotToken` deliberately tracks VISIBLE output, not raw
        // deltas: a model part-way through a think block has not answered yet, so it must not win the
        // hedge race, stop the MQA-020 empty-answer failover, or report a TTFT it hasn't earned. The
        // provider's own stall watchdog still sees the raw deltas, so a long think can't trip a timeout.
        const paint = (text: string): void => {
          if (!text) return
          if (!gotToken) {
            ttftMs = Date.now() - startedAt
            askTiming.firstVisible(req.id)
            // Tokens are flowing, so these credentials demonstrably work — clear any prior auth
            // verdict (MQA-003/MQA-004) rather than leaving a stale "broken" mark on a live provider.
            recordSuccess(provider)
            // F3 hedge: this leg's first token is its bid to win — aborts whatever the other leg is doing.
            if (race) {
              race.gate.declareWinner(race.leg)
              // Re-assert WHO actually answered. Both legs announce themselves when they start, so if
              // the backup started second and the primary then won, the UI's last streamMeta named the
              // loser — the answer would be attributed to a provider that produced none of it.
              turn.send(IPC.streamMeta, { id: req.id, provider, tier, usedScreen: screenGrounded })
            }
          }
          gotToken = true
          turn.send(IPC.streamDelta, { id: req.id, text })
        }
        // Both transport errors and explicit incomplete terminals share the same retry/hedge policy.
        const failAttempt = (message: string): void => {
          if (race && race.gate.isLoser(race.leg)) return
          if (!race) streams.delete(req.id)
          auditLog('provider.failed', { provider, gotToken, retry: retryCount })
          // "You ran out" — a rate limit (429), spent credit, or a Claude Pro / Codex subscription
          // usage-cap — is NOT a dead key, and each needs its own cooldown + message. Classify it FIRST
          // (exhaustion.ts), so a rate-limited Claude backs off for its Retry-After window, an out-of-
          // credit key demotes for ~1h instead of being re-tried as primary every ask, and a spent
          // subscription window demotes until its reset. This is the OmniRoute integration: the circuit
          // breaker now remembers token/credit exhaustion, not only credential rejections.
          const exhaustion: ExhaustionSignal | null =
            !gotToken && provider !== 'local' ? classifyExhaustion(message) : null
          if (exhaustion) {
            if (exhaustion.kind === 'rate-limit') recordRateLimited(provider, exhaustion.retryAfterMs)
            else
              recordExhausted(provider, exhaustion.kind, {
                retryAfterMs: exhaustion.retryAfterMs,
                resetAt: exhaustion.resetAt,
                message: String(message)
              })
          }
          // MQA-003/MQA-004: remember a CREDENTIAL rejection (not a transport blip) so routing can stop
          // re-paying this provider's round trip on every subsequent ask, and so Settings can finally
          // tell the user their key stopped working instead of reporting it ready forever.
          // MQA-101: Dust's own auth-rejection wording drifts across API versions and the current
          // "does not have a valid authenticated credential" phrasing carries no 401 digits, so the
          // generic isAuthFailure misses it — the circuit breaker never trips for a genuinely dead Dust
          // session. dust.ts already maintains the broadened matcher for exactly this; use it for Dust.
          // Gated on !exhaustion so a "403 insufficient_quota" is not double-counted as a dead key, AND on
          // provider !== 'local' — the on-device model has no credentials to reject, and a local runtime
          // error whose text happens to match isAuthFailure (e.g. an EACCES "permission denied" from a
          // file lock re-hashing the model) must NOT cool 'local' down. If it did, the skip-cooling-primary
          // fast path would swap a privacy-pinned local vision request onto a cloud provider — uploading a
          // screenshot the user pinned to on-device-only. Local failures are handled by local-runtime.ts's
          // own restart budget, never by this credential breaker.
          const isCredentialRejection =
            !exhaustion &&
            provider !== 'local' &&
            (provider === 'dust' ? isDustAuthError({ message }) : isAuthFailure(message))
          if (!gotToken && isCredentialRejection) recordAuthFailure(provider, String(message))
          // Do NOT retire a CLI for a usage-cap: a spent Claude Pro / Codex window is a TEMPORARY lockout
          // that refills at a known time, not a dead login — retiring it would force a needless re-login.
          // Only a genuine auth failure retires the CLI.
          if (!gotToken && !exhaustion) retireCli(provider, message)
          // Pre-token transient failure (dropped socket, 5xx, 429, DNS blip): retry the SAME provider
          // with bounded backoff before switching. `gotToken` guards it — once tokens are on the wire
          // we never re-run. A cancel handle keeps an abort during the backoff wait from firing the retry.
          // Waterfall: when another configured provider can take over (e.g. Dust down but a Claude/GPT key
          // is set), cap same-provider retries at ONE so the API answers in seconds instead of after the
          // full ~30s of retrying a dead primary. With nowhere to fall over to, keep the full retry budget.
          // A request routed to Métis Local stays on-device. Cloud providers may waterfall into another
          // configured provider, but a local failure must be surfaced to the user instead of silently
          // uploading the transcript/screenshot they explicitly chose to process locally.
          // (pickFailover may also name 'local' here — a sole cloud provider that transport-fails now
          // retries once and then answers on-device instead of burning the full ~30s retry budget.)
          const hasFailoverTarget = provider !== 'local' && !!pickFailover(attempted.concat(provider))
          const retryBudget = hasFailoverTarget ? 1 : MAX_TRANSIENT_RETRIES
          // A rate-limit is retryable IN PLACE only if the server's window is short enough to wait inside
          // a live ask — a 5-minute Retry-After means "go to the backup now", not "freeze the UI". A hard
          // exhaustion (credit/usage-cap) is NEVER retried in place: money and subscription windows do not
          // return on a sub-second backoff, so we fail straight over.
          const rateLimitWaitMs =
            exhaustion?.kind === 'rate-limit' && exhaustion.retryAfterMs != null ? exhaustion.retryAfterMs : null
          const rateLimitTooLongToWait = rateLimitWaitMs != null && rateLimitWaitMs > MAX_ASK_RETRY_WAIT_MS
          const hardExhaustion = exhaustion != null && exhaustion.kind !== 'rate-limit'
          if (
            !gotToken &&
            retryCount < retryBudget &&
            isTransient(message) &&
            !hardExhaustion &&
            !rateLimitTooLongToWait
          ) {
            const delayMs = nextBackoff(retryCount, { retryAfterMs: rateLimitWaitMs ?? undefined })
            auditLog('provider.retry', { provider, attempt: retryCount + 1, delayMs })
            const timer = setTimeout(() => attempt(provider, attempted, retryCount + 1, race), delayMs)
            // Under a race the combined abort registration set up before either leg started already
            // covers cancellation (see the hedge dispatch below) — track this timer there instead of
            // overwriting it, so cancelling mid-backoff still clears the pending retry.
            if (race) race.gate.addCleanup(() => clearTimeout(timer))
            else streams.set(req.id, { abort: () => clearTimeout(timer) })
            return
          }
          // Retries exhausted or non-transient: fall over to another provider (pre-token only). When the
          // just-failed provider ran OUT (credit/tokens/usage-cap), prefer a free-tier backup or local.
          const preferFree = exhaustion != null && s.resilience.preferFreeOnExhaustion
          if (!gotToken && provider !== 'local' && failover(attempted.concat(provider), preferFree, race)) return
          // Replace raw client transport strings ("Unexpected network error from DustAPI: fetch failed")
          // with a clean message; keep the Dust-auth one-click reconnect path; else pass the message.
          // Reaching here means failover found NO backup — so an exhaustion message names the limit and
          // the fix (add a provider / add credit / wait for the reset) instead of a misleading
          // "Connection issue" (the old bug: a 429 was reported as a network fault) or a raw provider
          // string like "Claude AI usage limit reached|1754160000".
          const friendly = exhaustion
            ? exhaustion.kind === 'rate-limit'
              ? `${def.label} is rate-limited right now and no backup is configured. Add another provider in Settings → AI, or wait a moment and try again.`
              : exhaustion.kind === 'usage-cap'
                ? `${def.label} hit its usage limit${
                    exhaustion.resetAt ? ` (${formatResetPhrase(exhaustion.resetAt)})` : ''
                  }. Add another provider in Settings → AI to keep going.`
                : `${def.label} is out of credit. Add credit or switch providers in Settings → AI.`
            : // A gateway between Métis and the model can fail for a reason only its OPERATOR can
              // clear — a dead account token, a half-deployed Worker. Those arrive as a 502/503, which
              // matches isTransient below, so without this branch the user is told to check their
              // network while the real cause is a secret on the proxy. The proxy marks exactly those
              // (and deliberately NOT its transient upstream blips, which SHOULD retry), so the marker
              // is the signal that this sentence is already the actionable one — pass it through
              // rather than replacing it. Ahead of isTransient because 502 matches both.
              isProxyOperatorFault(message)
              ? stripProxyFaultMarker(message)
              : isTransient(message)
                ? "Connection issue — couldn't reach the provider after retrying. Check your network and try again."
                : // MQA-101: use dust.ts's maintained matcher, not a second copy of the phrasing regex —
                  // the inline copy missed the current "authenticated credential" wording, so a dead Dust
                  // session surfaced its raw 401 instead of this reconnect prompt.
                  provider === 'dust' && isDustAuthError({ message })
                  ? 'Your Dust session expired and could not refresh automatically. Open Settings and reconnect Dust once.'
                  : // MQA-062: a CLI provider has no API key to "re-enter" — sending the user to Settings →
                    // AI for a key that does not exist is an actively wrong remedy. Name the real fix: sign
                    // the CLI back in and reconnect it (retireCli has already retired the stale flag).
                    def.kind === 'cli' && isAuthFailure(message)
                    ? `${def.label} is no longer signed in. Sign in to the CLI again, then reconnect it in Settings → AI.`
                    : // MQA-005: a credential rejection used to fall through as the provider's raw string —
                      // users saw literally "403 status code (no body)", which names neither the problem nor
                      // the fix. Say which provider failed and where to go, matching the no-key path's copy.
                      isAuthFailure(message)
                      ? `${def.label} rejected your API key (it may have been revoked, expired, or disabled). Open Settings → AI to re-enter it.`
                      : message
          if (!race || race.gate.markDead(race.leg) === 'surface') {
            // Terminal for the whole race, so release the COMBINED abort registration too. The non-race
            // path already deleted its entry at the top of onError; without this the map kept the
            // HedgeRace and both handles alive for every hedged ask that ended in an error.
            if (race) streams.delete(req.id)
            // The renderer retains partial deltas on error. Visible length is not proof of
            // completion: never turn a truncated/error response into a successful result.
            turn.send(IPC.streamError, { id: req.id, message: friendly })
          }
        }
        const systemParts = buildSystemParts(
          req,
          s.mode,
          s.profile,
          s.modePrompts,
          s.contextDocs[s.mode] || [],
          s.outputLanguage,
          s.summaryLanguage,
          s.systemPrompt,
          s.askCaveman,
          s.codingLevel
        )
        const handle = createStream({
          providerId: provider,
          kind: def.kind,
          apiKey: viaOperator ? '' : key,
          viaOperator,
          operatorTransport: operatorTransport ?? undefined,
          baseURL,
          workspaceId: s.dustWorkspaceId,
          // Dust OAuth tokens (imported from the local CLI) expire after ~1h. On a pre-token 401 the
          // stream asks for fresh creds: re-mint via the CLI, persist them, and replay once — so an
          // expired token self-heals invisibly instead of surfacing an error.
          refreshDustAuth: provider === 'dust' ? makeRefreshDustAuth(s) : undefined,
          beforeProviderAttempt: brain.refresh,
          model,
          temperature: s.temperature,
          // Reasoning-by-default models (Kimi, DeepSeek V4) burn hidden tokens and stall a 15s live-suggest
          // budget unless told otherwise — providers.ts reasoningEffortFor decides per provider AND tier;
          // undefined for every other provider, so their request bodies stay byte-identical.
          reasoningEffort: reasoningEffortFor(provider, tier, s.thinkingMode === 'always'),
          idleMs,
          systemParts,
          system: systemParts.cachedPrefix + systemParts.volatile,
          promptCacheKey: isOpenAICloudCacheEligible(provider, def.kind, false)
            ? makePromptCacheKey(s.mode, skillLockHashForMode(s.mode))
            : undefined,
          req,
          handlers: {
            onDelta: (text) => {
              // F3 hedge: a leg that already lost the race is aborted, but a chunk already in flight when
              // abort() fires can still reach here once — swallow it rather than let two legs both paint.
              if (race && race.gate.isLoser(race.leg)) return
              paint(think.push(text))
            },
            onDone: (u, completion) => {
              if (race && race.gate.isLoser(race.leg)) return
              // Release whatever the stripper is still holding: a tail that could have been a partial tag,
              // or — only when the answer would otherwise be blank — an unterminated think block. Must run
              // BEFORE the !gotToken check below, or a response that was entirely one unclosed think block
              // would be judged content-less and fail over despite having something to show.
              paint(think.flush())
              // Terminal transport delivery is not necessarily a completed answer (token ceiling,
              // unexpected EOF, etc.). Keep partial output, but never count it as delivered success.
              // Do not expose the raw provider-controlled reason in feedback or audit logs.
              if (completion?.status === 'incomplete') {
                failAttempt('The provider stopped before completing the response. Try again.')
                return
              }
              if (!race) streams.delete(req.id)
              // MQA-020 (belt-and-braces half): a provider that completes with ZERO content deltas has not
              // answered — the user gets a blank bubble and the waterfall stops, because "done" reads as
              // success. The known instance was claude-cli settling an `is_error: true` terminal line as
              // success (fixed at source in llm/cli.ts), but ANY strategy that reaches onDone pre-token has
              // the same effect, so treat it as a pre-token failure here and let the normal failover run.
              // Only for cloud/CLI: a local no-output must surface rather than silently upload the request.
              if (!gotToken && provider !== 'local' && failover(attempted.concat(provider), undefined, race)) return
              // …and when that failover finds NOTHING left to try, this leg is finished without ever having
              // answered. Falling through to the success path below would be wrong twice over: under a race
              // it deletes the COMBINED abort registration (see the hedge dispatch) while the other leg is
              // still streaming — orphaning it past a user cancel, since askCancel then finds no entry — and
              // it ends the ask with a blank streamDone, the very MQA-020 empty bubble the branch above
              // exists to prevent. Die quietly if the other leg can still answer; otherwise surface a real
              // error, exactly as the local branch below does.
              if (!gotToken && provider !== 'local') {
                if (race && race.gate.markDead(race.leg) !== 'surface') return
                if (race) streams.delete(req.id)
                turn.send(IPC.streamError, {
                  id: req.id,
                  message:
                    'That provider returned an empty answer, and there was no other provider to try. Check your providers in Settings.'
                })
                return
              }
              // MQA-102: the cloud/CLI branch above is deliberately gated `provider !== 'local'`, so a LOCAL
              // completion with zero content deltas used to fall straight through to streamDone — the exact
              // blank-bubble MQA-020 fixed for cloud/CLI, still live for the on-device last resort (the
              // "my key died" end state, where local is what answers). Surface it as an actionable error
              // instead. No failover: a local failure must never silently upload the request to cloud.
              if (!gotToken && provider === 'local') {
                if (!race || race.gate.markDead(race.leg) === 'surface') {
                  if (race) streams.delete(req.id) // terminal for the race — same release as the error path
                  turn.send(IPC.streamError, {
                    id: req.id,
                    message:
                      'Métis Local produced no answer — try again, or add a cloud provider in Settings for longer questions.'
                  })
                }
                return
              }
              // Latency + token telemetry (metadata only) — feeds the p50/p95 latency + cost evals (H/D/F).
              auditLog('provider.request', {
                provider,
                model,
                mode: req.mode,
                tier,
                phase: 'done',
                ttftMs,
                totalMs: Date.now() - startedAt,
                inputTokens: u.inputTokens,
                outputTokens: u.outputTokens,
                cacheRead: u.cacheRead,
                cacheWrite: u.cacheWrite,
                cacheUncached: u.cacheUncached,
                cacheStatus: u.cacheStatus,
                cacheTtl: u.cacheTtl
              })
              // Record every completed model request, including live suggestions and meeting recaps.
              // The mode distinguishes background work from a user question; only metrics and a local
              // closed-taxonomy classification cross the Operator ingest boundary, never prompt content.
              let skillId: string | undefined
              let skillVersion: string | undefined
              if (req.mode === 'answer' || req.mode === 'vision') {
                try {
                  const skill = loadVerifiedSkill(isBuiltinConversationMode(s.mode) ? s.mode : 'humanizer')
                  skillId = skill.id
                  skillVersion = skill.version
                } catch {
                  /* integrity errors already fail closed on the ask path */
                }
              }
              void recordOperatorAsk(s, {
                id: req.id,
                mode: req.mode,
                skillId,
                skillVersion,
                provider,
                model,
                ttftMs,
                totalMs: Date.now() - startedAt,
                inputTokens: u.inputTokens,
                outputTokens: u.outputTokens,
                cacheRead: u.cacheRead,
                cacheWrite: u.cacheWrite,
                cacheUncached: u.cacheUncached,
                cacheStatus: u.cacheStatus,
                cacheTtl: u.cacheTtl,
                outcome: 'answered',
                // Do not pass the prompt to telemetry. Empty/background prompts remain honestly 'unknown'.
                questionType: classifyQuestionType(req.prompt, { vision: req.mode === 'vision' }),
                vision: req.mode === 'vision',
                pathTag: pathTagForSeatProvider(provider, viaOperator)
              })
              // The winning leg's success is the whole race's terminal outcome — drop the combined abort
              // registration set up before either leg started (see the hedge dispatch below).
              if (race) streams.delete(req.id)
              turn.send(IPC.streamDone, { id: req.id, ...u })
              // Act 5 trial hook (MQA-281): the ONE seam that fires on a real, successfully-delivered
              // result (gotToken is guaranteed true above) — never on install/launch. Cheap no-op unless
              // this is the very first qualifying (suggest/summary/recap) result this install has ever
              // produced; the demo-tagged check is belt-and-suspenders (see noteQualifyingUse's header).
              noteQualifyingUse(req.mode, req.prompt, req.transcript)
            },
            onError: failAttempt
          }
        })
        if (race) race.gate.setHandle(race.leg, handle)
        else streams.set(req.id, handle)
      }

      // OPERATOR.md: a connected working CLI wins every user question (last-clicked primary).
      // req.providerOverride still wins (Dust retrieval / Spotlight Ref).
      const cliPrimary = pickWorkingCliPrimary({
        cliConnected: s.cliConnected,
        lastClickedCli: s.lastClickedCli,
        allowed
      })
      const operatorRoute = nextAskRoute({
        cliConnected: s.cliConnected,
        lastClickedCli: s.lastClickedCli,
        allowed,
        fundedProviders: operatorFundedProviders()
      })
      const routedActive =
        !cliPrimary && operatorRoute.tier === 'operator' && operatorRoute.provider in PROVIDERS
          ? (operatorRoute.provider as ProviderId)
          : s.provider
      // Métis Local outranks cliPrimary (never providerOverride) when eligible: see pickPrimaryProvider. The router
      // evaluates localPrimaryEligibleFor (routingMode-aware) at the tier the request really runs at.
      const localPrimaryEligible = route.localPrimaryEligible
      const localVisionRequired = localVisionPrivacyRequired(req, s)
      const primary = pickPrimaryProvider(
        req.providerOverride,
        localPrimaryEligible,
        cliPrimary,
        routedActive,
        localVisionRequired
      )
      // MQA-003: when the primary's credentials were just rejected — OR its live budget is nearly spent
      // (resilience.budgetPreempt) — start at the next eligible provider instead of re-paying its round trip
      // on every ask (measured 6.5–9.3s wasted against a 15s live-suggest budget). It stays in `attempted` so
      // the walk never circles back to it. pickFailover returns null for a pinned Dust-agent request, so a
      // pinned ask is never silently substituted.
      const primaryUnavailable = isCoolingDown(primary) || (s.resilience.budgetPreempt && isBudgetExhausted(primary))
      const skipDeadPrimary = primaryUnavailable ? pickFailover([primary]) : null

      // F3 hedge: a fresh, base-tier interactive ask (answer/vision/suggest) races a backup provider
      // against the primary if the primary hasn't produced a token within HEDGE_DELAY_MS — see
      // main/llm/hedge.ts's HedgeRace for the full contract. Scoped to a genuinely fresh first attempt
      // (never a preempted-primary substitution) and to requests that could actually fail over at all
      // (a pinned Dust-agent ask has nothing valid to race against).
      const hedgeEligible =
        false &&
        s.resilience.hedge &&
        !skipDeadPrimary &&
        // MQA-147: never race a LOCAL primary. The hedge leg is a fresh dispatch, not a failover out of the
        // local leg, so neither `provider !== 'local'` failover guard ever sees it — a screenshot the user
        // pinned to on-device (localVisionPrivacyRequired) was POSTed to a keyed cloud provider 3s in, and a
        // local no-output silently uploaded the request instead of surfacing. This one conjunct subsumes the
        // vision pin (pickPrimaryProvider returns 'local' whenever it is set) and closes the same hole for an
        // in-scope local suggest. Without a race, the local leg's own terminals run un-suppressed, so the
        // "Nothing was sent to a cloud provider" message is actually delivered rather than markDead-swallowed.
        primary !== 'local' &&
        canHedgePrimary(primary) &&
        route.tier === 'base' &&
        (req.mode === 'answer' || req.mode === 'vision' || req.mode === 'suggest') &&
        allowCrossProviderFailover(req)
      if (hedgeEligible) {
        const race = new HedgeRace()
        // TRUE RACE (Tony's call): ANY cloud provider (never a CLI one, see canHedgePrimary) and the on-device
        // model start TOGETHER and the fastest answer wins. HEDGE_DELAY_MS exists to stop a merely-slow PAID
        // primary being billed twice for one ask, but an on-device backup has no per-request cost or quota, so
        // that head start would be pure latency whenever the cloud is the slower of the two. Quality is kept
        // because HedgeRace declares the winner on FIRST TOKEN, not on start order: a healthy cloud provider
        // that answers faster still wins; local only takes the ask when it genuinely gets there first.
        // This early pick decides the DELAY only: startHedgeLeg re-picks the provider at fire time against
        // the live primaryChain, so a primary that fails over in the meantime is still excluded correctly.
        const hedgeDelayMs =
          pickFailover([primary]) === 'local' ? 0 : req.mode === 'suggest' ? HEDGE_DELAY_SUGGEST_MS : HEDGE_DELAY_MS
        let hedgeTimer: NodeJS.Timeout | null = setTimeout(() => {
          hedgeTimer = null
          startHedgeLeg()
        }, hedgeDelayMs)
        // ONE launcher behind both triggers: the HEDGE_DELAY_MS timer (a primary that is merely slow) and
        // HedgeRace's own early pull-forward (a primary already dead — nothing left to give it time for).
        // race.markHedgeStarted() makes whichever fires second a no-op.
        function startHedgeLeg(): void {
          if (race.isDecided()) return
          // Snapshot, not the live array: primaryChain keeps growing under the primary leg while the hedge
          // runs, and `attempted` rides into every recursive attempt() this leg makes. Passing it on means the
          // hedge's OWN failover cascade also refuses to walk back onto a provider the primary already holds.
          const tried = primaryChain.slice()
          const backup = pickFailover(tried)
          if (!backup) {
            race.markHedgeUnavailable()
            return
          }
          race.markHedgeStarted()
          if (hedgeTimer) {
            clearTimeout(hedgeTimer)
            hedgeTimer = null
          }
          attempt(backup, tried, 0, { gate: race, leg: 'hedge' })
        }
        race.setHedgeStarter(startHedgeLeg)
        streams.set(req.id, {
          abort: () => {
            if (hedgeTimer) clearTimeout(hedgeTimer)
            race.abortAll()
          }
        })
        attempt(primary, [], 0, { gate: race, leg: 'primary' })
      } else {
        attempt(skipDeadPrimary ?? primary, skipDeadPrimary ? [primary] : [])
      }
    } catch (err) {
      failAskStart(err)
    }
  })

  ipcMain.handle(IPC.askCancel, (e, id: string) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    askTiming.cancel(streams, id)
    askTurns.cancel(id)
  })

  // Explicit "New chat" from the renderer (History screen button / Cmd+Shift+R). The renderer clears its
  // own history refs; this clears the main-owned carriers: the Dust conversation, the follow-up-memory
  // idle clock and the last capture held for follow-ups.
  ipcMain.handle(IPC.askResetContext, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    resetDustConversation()
    lastPlainAskAt = 0
    ocrCapture.forget()
  })

  // --- Audio capture arming ---
  ipcMain.handle(IPC.armAudio, (e, on: boolean, purpose?: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return false
    if (!takeHotPath('arm-audio')) return false
    if (on) audioSelfTest = purpose === 'self-test'
    setAudioArmed(!!on)
    if (!on) audioSelfTest = false
    return true
  })

  // --- Transcript, notes & feedback persistence ---
  ipcMain.handle(IPC.saveTranscript, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) throw new Error('Not signed in.')
    const m = SaveMeetingSchema.parse(raw)
    // ASR quality (1B.2b) — a live-only interim placeholder must never reach disk (see
    // TranscriptLineSchema.provisional's own doc comment). Belt-and-suspenders: listen.ts already
    // replaces a provisional line with the real one before it could ever be included here.
    m.lines = stripProvisionalLines(m.lines)
    // Fingerprint the exact durable payload before legacy timestamp normalization. A repeated payload
    // with startedAt=0 must resume the same receipt and reuse its first normalized identity.
    const payloadFingerprint = createHash('sha256')
      .update(JSON.stringify(m) ?? '')
      .digest('hex')
    const saveAuthGeneration = authSessionGeneration()
    const liveStartedAt = LiveMeetingStartedAtSchema.safeParse(m.startedAt)
    const saveOwner = liveStartedAt.success
      ? { startedAt: liveStartedAt.data, authGeneration: saveAuthGeneration }
      : undefined
    if (saveOwner && transcriptSaveReceipts.isMeetingDiscarded(saveOwner.startedAt, saveAuthGeneration))
      throw new Error('This meeting was discarded.')
    const receiptKey = `${saveAuthGeneration}:${payloadFingerprint}`
    return transcriptSaveReceipts
      .run(receiptKey, saveOwner, async (receipt) => {
        const assertSaveAdmission = (): void => {
          if (
            receipt.discarded ||
            receipt.discardRequested ||
            (saveOwner && transcriptSaveReceipts.isMeetingDiscarded(saveOwner.startedAt, saveAuthGeneration))
          ) {
            throw new Error('This transcript is being discarded.')
          }
        }
        assertSaveAdmission()
        if (receipt.completed.has('complete') && receipt.durablePath !== undefined) return receipt.durablePath
        if (!takeHotPath('save-transcript')) throw new Error('Could not save the transcript.')

        if (receipt.normalizedStartedAt === undefined) {
          // Use the same validity rule as saveMeeting, once per payload receipt. This keeps final save and
          // draft finalization on one identity, including retries of legacy zero timestamps.
          receipt.normalizedStartedAt =
            m.startedAt && Number.isFinite(m.startedAt) && Math.abs(m.startedAt) <= 8.64e15 ? m.startedAt : Date.now()
        }
        m.startedAt = receipt.normalizedStartedAt
        if (!receipt.settings) receipt.settings = getSettings()
        const saveSettings = receipt.settings

        // Persist the saved receipt before effects; retries retain its exact file and stage history.
        receipt.durablePath ??= await writeMeetingOnce(receipt, saveSettings, m, transcriptSaveReceipts, saveOwner)
        await transcriptSaveReceipts.journalIdle()
        assertSaveAdmission()
        const savedTranscriptPath = receipt.durablePath
        const completed = receipt.completed
        const mark = async (stage: TranscriptSaveSideEffect): Promise<void> => {
          completed.add(stage)
          await transcriptSaveReceipts.journalIdle()
        }

        if (!completed.has('summary-credit')) {
          assertSaveAdmission()
          recordMeetingSummarized(meetingDurationMin(m))
          await mark('summary-credit')
        }
        if (!completed.has('time-saved-credit')) {
          assertSaveAdmission()
          const words = wordsFromTexts(m.recap, ...m.lines.map((l) => l.text))
          const mins = estimateNoteTakingMinutes(words)
          if (mins > 0) {
            const credited = appendTimeSavedEvent({
              kind: 'note-taking',
              estimatedMinutes: mins,
              ids: { meeting: savedTranscriptPath }
            })
            if (!credited.ok) {
              // Keep this stage retryable; the durable transcript and earlier receipt stages remain recorded.
              throw new Error('Transcript saved, but time-saved accounting could not be completed.')
            }
          }
          await mark('time-saved-credit')
        }
        if (!completed.has('draft-cleanup')) {
          assertSaveAdmission()
          // Cleanup is best-effort and nonfatal inside clearDraftTranscript.
          await clearDraftTranscript(saveSettings, m.startedAt, savedTranscriptPath)
          assertSaveAdmission()
          await mark('draft-cleanup')
        }
        if (!completed.has('audit')) {
          assertSaveAdmission()
          auditLog('transcript.saved', {
            mode: m.mode,
            lines: m.lines.length,
            durMin: Math.round((Date.now() - m.startedAt) / 60_000),
            encrypted: !!saveSettings.encryptTranscripts
          })
          await mark('audit')
        }
        if (!completed.has('rebuild')) {
          assertSaveAdmission()
          // Join the full graph build to this receipt. Disregard closes admission and waits this promise
          // before deleting the source transcript, including when the debounce timer already fired.
          let settleRebuild!: () => void
          const rebuildSettled = new Promise<void>((resolve) => {
            settleRebuild = resolve
          })
          receipt.backgroundWork = receipt.backgroundWork
            ? Promise.all([receipt.backgroundWork, rebuildSettled]).then(() => undefined)
            : rebuildSettled
          try {
            await scheduleRebuild(assertSaveAdmission, settleRebuild)
          } catch (error) {
            settleRebuild()
            throw error
          }
          assertSaveAdmission()
          await mark('rebuild')
        }
        if (!completed.has('ingest')) {
          assertSaveAdmission()
          // Retry a failed ingest against the durable path without repeating transcript completion effects.
          // Preserve the first attempt's consolidation policy across retries.
          receipt.deferredIngest ??= saveSettings.brainConsolidation.enabled
          let settleIngest!: () => void
          const ingestSettled = new Promise<void>((resolve) => {
            settleIngest = resolve
          })
          receipt.backgroundWork = receipt.backgroundWork
            ? Promise.all([receipt.backgroundWork, ingestSettled]).then(() => undefined)
            : ingestSettled
          try {
            await enqueueIngest(
              savedTranscriptPath,
              { deferred: receipt.deferredIngest },
              assertSaveAdmission,
              settleIngest
            )
          } catch (error) {
            settleIngest()
            throw error
          }
          assertSaveAdmission()
          await mark('ingest')
        }
        if (!completed.has('speaker-save')) {
          assertSaveAdmission()
          // Matched saves stay registered until their live owner closes; unmatched saves get the text-name pass only.
          const matched = recordLiveSpeakerSave(m.startedAt, savedTranscriptPath)
          if (!matched) {
            const speakerBackfill = backfillSpeakerNames(savedTranscriptPath)
              .then((r) => void (r.pending && retryWhileTranscriptPending(() => backfillSpeakerNames(savedTranscriptPath))))
              .catch((error) => {
                warnSpeakerFailure('post-save text backfill failed', error)
              })
            receipt.backgroundWork = receipt.backgroundWork
              ? Promise.all([receipt.backgroundWork, speakerBackfill]).then(() => undefined)
              : speakerBackfill
          }
          await mark('speaker-save')
        }
        assertSaveAdmission()
        await mark('complete')
        return savedTranscriptPath
      })
      .then((path) => ({ path }))
  })

  registerRecoveredDraftCountIpc({ ipcMain, assertMainWindow, requireAuth, counter: recoveredDraftCount })

  // --- Mantu Intelligence brain (see src/main/brain/) ---
  registerBrainIpc({
    ipcMain,
    assertMainWindow,
    assertBrainReader,
    requireAuth,
    getWindow: () => win,
    showMessageBox: showMessageBoxOnOverlay,
    barCollapsedMaxHeight: BAR_COLLAPSED_MAX_HEIGHT
  })

  registerDraftTranscriptIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    captureAuthSessionBoundary,
    getSettings,
    captureDraftSettingsBoundary,
    saveDraftTranscript,
    preserveDraftTranscript,
    discardDraftTranscript
  })

  ipcMain.handle(IPC.saveNote, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) throw new Error('Not signed in.')
    // CAP-28: the same save-note path backs artifacts:saveAnswerNote (see note-save.ts).
    return { path: (await saveNoteWithEffects(SaveNoteSchema.parse(raw))).path }
  })

  // Answer feedback (good/bad) → audit log only. Metadata-only: the rating + answer kind, NEVER the
  // answer text or question (those would be content). Seeds the H-section acceptance-rate eval later.
  ipcMain.handle(IPC.answerFeedback, (e, raw: unknown) => {
    assertMainWindow(e)
    const r = raw as { rating?: unknown; kind?: unknown; askId?: unknown } | null
    const rating = r?.rating === 'up' || r?.rating === 'down' ? r.rating : null
    if (!rating) return
    auditLog('answer.feedback', { rating, kind: typeof r?.kind === 'string' ? r.kind : undefined })
    const askId = boundedAnswerAskId(r?.askId) // the answer actually rated, not the latest ask
    void recordOperatorRating(getSettings(), rating, askId)
  })

  // --- Import audio jobs (main-owned so navigation and overlay closure cannot interrupt them) ---
  registerImportAudioIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    getWindow: () => win,
    getImportJobs,
    importJobView
  })

  ipcMain.on(IPC.importDecoderReady, (e) => {
    if (!isDecoderSender(e)) {
      mainLog.warn('[import-decoder] rejected importDecoderReady from an unauthorized sender')
      return
    }
    const ready = decoderReadySlot.current
    if (!ready) return
    clearTimeout(ready.timer)
    decoderReadySlot.current = null
    ready.resolve()
  })
  ipcMain.on(IPC.importDecoderSourceAck, (e, raw: unknown) => {
    if (!isDecoderSender(e)) {
      mainLog.warn('[import-decoder] rejected importDecoderSourceAck from an unauthorized sender')
      return
    }
    const parsed = ImportDecoderCompleteSchema.safeParse(raw)
    if (!parsed.success || !sourceAck || sourceAck.jobId !== parsed.data.jobId) return
    clearTimeout(sourceAck.timer)
    const ack = sourceAck
    sourceAck = null
    ack.resolve()
  })
  ipcMain.handle(IPC.importDecoderChunk, async (e, raw) => {
    assertDecoderSender(e)
    const parsed = ImportDecoderChunkSchema.parse(raw)
    if (parsed.jobId !== decoderJobId || !importJobs) throw new Error('Import decoder job mismatch.')
    await importJobs.acceptDecodedChunk(parsed.jobId, parsed.seq, parsed.totalChunks, parsed.samples)
  })
  ipcMain.handle(IPC.importDecoderComplete, async (e, raw) => {
    assertDecoderSender(e)
    const parsed = ImportDecoderCompleteSchema.parse(raw)
    if (parsed.jobId !== decoderJobId || !importJobs) throw new Error('Import decoder job mismatch.')
    // Free the decoder window BEFORE finishDecoding can pump the next FIFO job — finishDecoding clears
    // activeJobId and pumps in its own finally, so a closeImportDecoder left for AFTER it (in this
    // handler's finally) runs too late and startImportDecoder's "already active" guard cascade-fails
    // every queued job. Mirrors the ffmpeg onComplete path, which frees its slot first for the same reason.
    await closeImportDecoder(parsed.jobId)
    await importJobs.releaseDecodeSlot(parsed.jobId)
    try {
      await importJobs.finishDecoding(parsed.jobId)
    } finally {
      await closeImportDecoder(parsed.jobId)
    }
  })
  ipcMain.handle(IPC.importDecoderFailed, async (e, raw) => {
    assertDecoderSender(e)
    const parsed = ImportDecoderFailedSchema.parse(raw)
    if (parsed.jobId !== decoderJobId || !importJobs) throw new Error('Import decoder job mismatch.')
    // Same ordering requirement as importDecoderComplete above: free the slot before failDecoder can pump.
    await closeImportDecoder(parsed.jobId)
    await importJobs.releaseDecodeSlot(parsed.jobId)
    try {
      await importJobs.failDecoder(parsed.jobId, parsed.error)
    } finally {
      await closeImportDecoder(parsed.jobId)
    }
  })

  // --- Metrics, export, graph and folder pickers ---
  registerWorkspaceIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    publicSettings,
    showOpenDialog: (options) => (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)),
    openPath: (path) => openUserPath(path, (target) => shell.openPath(target)),
    pathExists: existsSync
  })

  // Local, Dust-independent PDF export of a recap — works with zero external prerequisites (no Dust
  // tool config, no Graph scope). Renders a small self-contained HTML doc in a hidden throwaway window
  // and prints it via Electron's own printToPDF; no PDF npm dependency needed for this one job.
  ipcMain.handle(IPC.recapPdf, async (e, input: { markdown?: string; title?: string }) => {
    assertMainWindow(e)
    if (!requireAuth()) throw new Error('Not signed in.')
    const md = typeof input?.markdown === 'string' ? input.markdown : ''
    if (!md.trim()) throw new Error('No recap to export.')
    const safeName = (input?.title || 'Meeting recap').replace(/[\\/:*?"<>|]/g, '-')
    const html = recapMarkdownToHtml(md, input?.title)
    const pdfWin = new BrowserWindow({
      title: 'Métis',
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: DEVTOOLS_ENABLED,
        webSecurity: true
      }
    })
    let buffer: Buffer
    try {
      await pdfWin.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(html))
      buffer = await pdfWin.webContents.printToPDF({ printBackground: true })
    } catch {
      return { ok: false as const, error: 'Could not render the recap PDF.' }
    } finally {
      pdfWin.destroy()
    }
    // The shared export service owns the save dialog (anchored to `win`: Métis is an accessory app, so an
    // unanchored dialog can fail to surface), the destination preview, the conflict policy and the receipt.
    const result = await exporter.exportFile({
      kind: 'recap-pdf',
      bytes: buffer,
      label: 'recap PDF',
      dialog: { defaultPath: `${safeName}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] }
    })
    if (result.ok) return { ok: true as const, path: result.receipt.destination, receipt: result.receipt }
    return 'cancelled' in result
      ? { ok: false as const, cancelled: true as const }
      : { ok: false as const, error: result.error }
  })

  // --- Recall (meeting history): list/search/open ---
  const history = createHistoryTracer({ audit: auditLog })
  registerHistoryIpc({ ipcMain, assertMainWindow, requireAuth, history, openPath: (path) => openUserPath(path, (target) => shell.openPath(target)) })
  registerHistoryTraceIpc(assertMainWindow, requireAuth, history)

  // --- Listening state (tray icon + Dust conversation reset + power-save block) ---
  registerInputCaptureIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    inputSessionAuthority,
    ...owners.inputCapture,
    commandMicActivationAuthority,
    getWin: () => win,
    getCommandMicActivationLeaseId: () => commandMicActivationLeaseId,
    setCommandMicActivationLeaseId: (id) => {
      commandMicActivationLeaseId = id
    },
    getCommandSpeechCapture: () => commandSpeechCapture,
    conversationCapture: conversation.runtime ?? undefined,
    currentInputSessionContext,
    captureAuthSessionBoundary,
    commandMicAvailability,
    commandMicActivationFrameFromEvent: activationFrameFromEvent,
    commandMicOwner,
    commandSpeechOwnerFromEvent,
    commandLeaseCurrentAndAllowed,
    armCommandMicLeaseTimeout,
    clearCommandMicLeaseTimer,
    schemas: {
      inputSessionStop: InputSessionStopRequestSchema,
      commandSpeechStart: CommandSpeechStartSchema,
      commandSpeechFrame: CommandSpeechFrameSchema,
      commandSpeechFinish: CommandSpeechFinishSchema,
      commandSpeechCancel: CommandSpeechCancelSchema
    }
  })
  conversation.registerIpc(ipcMain, assertMainWindow)
  if (voiceActions) registerVoiceActionsIpc(ipcMain, assertMainWindow, voiceActions)
  spokenRepliesWiring.registerIpc(ipcMain, assertMainWindow)
  registerCommandConfirmIpc(ipcMain, assertMainWindow, commandConfirm, () => win)
  registerMeetingMicIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    isInputClosing: () => inputSessionAuthority.isClosing,
    isCaptureLifecycleReady: () => inputPowerLifecycleHooksReady,
    isMainWindowVisible: () => !!win && !win.isDestroyed() && win.isVisible(),
    activationFrameFromEvent,
    activation: meetingStartActivationAuthority,
    capture: meetingMicCaptureAuthority,
    onCapturing: (startedAt) => {
      inputSessionAuthority.markMeetingCapturing(startedAt)
    },
    onStartRequested: () => meetingAutoStart.noteStartRequested()
  })
  registerMeetingPhaseIpc({
    ipcMain,
    assertMainWindow,
    requireAuth,
    authority: inputSessionAuthority,
    acceptTransition: acceptLiveSpeakerTransition,
    consumeMeetingStartActivation: (event) => {
      const frame = activationFrameFromEvent(event)
      return !!frame && meetingStartActivationAuthority.consume(frame, MEETING_START_ACTION)
    },
    setListeningActive,
    setTrayRecording,
    setRecordingPowerSaveBlock,
    releaseParakeet: parakeetRelease,
    releaseSpeakerEmbedding: () => releaseSpeakerEmbedding('live'),
    onMeetingStart: () => {
      if (speakerIdProcessingEnabled()) speakerIdInstance?.resetSession()
      resetDustConversation()
      const s = getSettings()
      void tellTeamsMeetingChat(s.teamsChatNotice)
      const dustKey = getApiKey('dust')
      const baseAgent = (s.providerModels['dust'] || '').trim()
      if (dustKey && s.dustWorkspaceId && baseAgent) {
        void prewarmDustConversation(
          { apiKey: dustKey, workspaceId: s.dustWorkspaceId, baseURL: s.dustBaseUrl },
          baseAgent
        )
      }
    }
  })

  // --- Window management ---
  registerOverlayAirIpc({ ipcMain, assertMainWindow,
    setPointerOverAir: (air) => ((overlayPointerOverAir = air), applyHideClickThrough()) })
  ipcMain.handle(IPC.windowResize, (e, payload: { height: number; width?: number }) => {
    assertMainWindow(e)
    moveSizeLatch.release()
    const display = win ? screen.getDisplayMatching(win.getBounds()) : null
    if (display && resolvedOverlayPlacementForDisplay(display) === 'right-edge') return
    // Hide rest stays the 1–8px hairline. The 120px hug floor and BAR_MIN_HEIGHT (44) must not
    // grow it into a visible slab.
    if (!settingsSurfaceOpen() && islandResting() && liveOverlayLayout() === 'hide') return
    // A view can opt into reporting its own visible width (the collapsed control mini-pill, and a toast
    // that widens the pill to fit itself while minimized) instead of relying on the fixed
    // BAR_WIDTH/PILL_WIDTH guess. Without this the pill's real content (~170px) sat centered inside the
    // fixed 220px window, leaving an invisible ~25px-per-side strip that still blocked clicks to whatever
    // was behind it. Floor/ceiling guard against a measurement glitch reporting something absurd — the
    // ceiling is BAR_WIDTH itself since nothing legitimately needs to be wider than the full bar (a lower
    // ceiling here once clipped a wider toast's own content that had genuinely asked for more room).
    if (typeof payload?.width === 'number' && Number.isFinite(payload.width) && !onboardingExclusiveLive()) {
      const layout = liveOverlayLayout()
      const nextWidth = overlayHugNextWidth({
        reportedWidth: payload.width,
        maxWidth: BAR_WIDTH,
        circleRest: circleRestActive(isMinimized(), layout, getSettings().overlayOrbStyle)
      })
      const rest = overlayRestSize(layout)
      // Revealed Hide/Island keeps BAR_WIDTH. Hug 120 + height 44 was the Ultron Show Métis stub.
      if (
        overlayAllowsHugWidth({
          minimized: isMinimized(),
          islandResting: islandResting(),
          restWidth: rest.width,
          nextWidth
        })
      ) {
        currentWidth = nextWidth
      }
    }
    // Same finite-number guard as width: a NaN/Infinity height from a renderer layout glitch would
    // otherwise reach resizeTo's Math.round/min/max unclamped, poisoning them to NaN and making
    // win.setBounds throw or leave the window in a broken size. Fall back to BAR_HEIGHT instead.
    const height = typeof payload?.height === 'number' && Number.isFinite(payload.height) ? payload.height : BAR_HEIGHT
    resizeTo(height)
  })
  ipcMain.handle(IPC.windowMode, (e, mode: unknown) => {
    assertMainWindow(e)
    if (mode === 'settings') applySettingsSurface()
    else {
      if (settingsSurfaceOpen()) leaveSettingsSurface()
      // History or another surface took over from Settings: stay open.
      if (mode === 'surface') applyOverlayChrome({ type: 'surface-open' })
      setWindowMode()
    }
    noteOverlay('settings')
  })
  ipcMain.handle(IPC.windowMinimize, (e, narrow: unknown) => {
    assertMainWindow(e)
    setMinimizedWidth(!!narrow)
    noteOverlay('renderer')
  })
  ipcMain.handle(IPC.windowAnchorTop, (e) => {
    assertMainWindow(e)
    anchorTopCenter()
    noteOverlay('renderer')
  })
  ipcMain.handle(IPC.windowRevealWidth, (e) => {
    assertMainWindow(e)
    restoreBarWidth()
    noteOverlay('renderer')
  })
  ipcMain.handle(IPC.overlayPin, (e, on: unknown) => void (assertMainWindow(e),
    applyOverlayChrome({ type: 'set-pin', pinned: on === true })))
  ipcMain.handle(IPC.overlayParkAfterHide, (e, force?: unknown) => {
    if (isRecentlyRetiredOverlaySender(e)) return
    assertMainWindow(e)
    parkOverlayAfterHideSpring(force === true)
    noteOverlay('renderer')
  })
  // Renderer ErrorBoundary catch: persist via the same sink as onFatal's main-process crashes, so a
  // caught render-throw survives to disk instead of only reaching console (gated behind
  // ASKTOTO_DEBUG_RENDERER, never on in a packaged build).
  ipcMain.handle(IPC.rendererCrash, (e, raw: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    if (!allowRendererCrashFile()) return // one renderer crash file per 10 s (D10-13)
    const r = raw as { message?: unknown; stack?: unknown; componentStack?: unknown } | null
    const message = typeof r?.message === 'string' ? r.message : 'unknown renderer error'
    const stack = typeof r?.stack === 'string' ? r.stack : ''
    const componentStack = typeof r?.componentStack === 'string' ? r.componentStack : ''
    const context = RendererCrashContextSchema.safeParse(raw)
    persistCrash(
      'renderer-error-boundary',
      `${message}\nstack: ${stack}\ncomponentStack: ${componentStack}`,
      message,
      context.success ? context.data : undefined
    )
  })
  // Drag the overlay from anywhere on the bar (the renderer's JS drag drives this with screen-pixel deltas).
  ipcMain.handle(IPC.windowMoveBy, (e, d: unknown) => {
    assertMainWindow(e)
    if (onboardingExclusiveLive()) return
    const { dx, dy, end } = (d ?? {}) as { dx?: number; dy?: number; end?: boolean }
    if (typeof dx === 'number' && typeof dy === 'number' && Number.isFinite(dx) && Number.isFinite(dy)) {
      if (end === true) { orbDrag.end(); moveSizeLatch.release() } else moveBy(dx, dy)
    }
  })
  ipcMain.handle(IPC.windowHide, (e) => {
    assertMainWindow(e)
    hardStopInputSession('window-hidden')
    win?.hide()
    noteOverlay('renderer')
  })
  registerWindowControlsIpc({ ipcMain, assertMainWindow, getWindow: () => win })
  ipcMain.handle(IPC.windowToggle, (e) => {
    assertMainWindow(e)
    toggleVisible()
  })
  // Quit, Relaunch and the quit-flush ack (Q02); see quit-ipc.ts.
  registerQuitIpc({
    ipcMain,
    app,
    quitTrace,
    assertMainWindow,
    isMainWindowSender,
    markQuitFlushDone,
    acknowledgeQuitFlush: () => quitLifecycle.acknowledgeQuitFlush()
  })
  // Auto-update: check, download, install (deferred while capture or a task runs) and the lifecycle push; see update-ipc.ts.
  registerUpdateIpc({ ipcMain, assertMainWindow, requireAuth, getWindow: () => win, ...updater })
  // --- Mail draft ---
  // mailto: fallback for the follow-up draft (Phase 1) — opens the user's own default mail client with
  // a prefilled draft; sending stays entirely manual. No attachments possible via mailto (real Outlook
  // drafts with attachments are a later phase, gated on Microsoft Graph scope consent). Some mail
  // clients/OSes cap mailto: URL length, so long bodies are truncated with the full text left on the
  // clipboard instead of silently cutting content the user can't recover.
  ipcMain.handle(IPC.openMailDraft, (e, input: { subject?: string; body?: string }) => {
    assertMainWindow(e)
    if (!requireAuth()) throw new Error('Not signed in.')
    const subject = typeof input?.subject === 'string' ? input.subject : ''
    const rawBody = typeof input?.body === 'string' ? input.body : ''
    const MAX_BODY = 1500, truncated = rawBody.length > MAX_BODY
    const body = truncated
      ? rawBody.slice(0, MAX_BODY) + '\n\n[Truncated — full text copied to your clipboard.]'
      : rawBody
    if (truncated) clipboard.writeText(rawBody)
    void shell.openExternal(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`)
      .catch(() => undefined)
    return { truncated }
  })
}

// ─── asr-model:// custom protocol ────────────────────────────────────────────
// The packaged renderer loads over file://, which cannot fetch from the network.
// We register a privileged custom scheme so the Whisper worker and transformers.js
// can load bundled model weights (and the ONNX-runtime WASM blobs) via fetch()
// without any network call. registerSchemesAsPrivileged MUST run before app ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'asr-model',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
])

const handoffDeps = { app, commandControl, getWindow: () => win, audit: auditLog }
const ctx = { app, dialog, ...startupDiagnostics(app) }
if (!claimStartup({ ...ctx, reveal: () => reveal('second-instance', { focus: true }), argv: handleSmokeReopenProbe })) {
  // G85: unsupported OS or lost the single-instance lock; quit requested, nothing booted.
} else {
  installHandoff(handoffDeps) // G37: only the lock winner registers metis:// and second-instance forwarding
  app
    .whenReady()
    .then(async () => {
      await migrateSettingsFileOnBoot() // G09: bounded, never rejects; runs before any window or IPC handler can save settings
      const resourcesRoot = app.isPackaged ? process.resourcesPath : join(__dirname, '..', '..', 'resources')
      const { packageRuntimeContract, verifiedPackageContract } = await prepareSpeechPackRuntime(
        resourcesRoot,
        app.isPackaged
      )
      commandControl.initialize(powerMonitor, initLogging, mainLog)
      // Capture admission remains closed unless both suspend and lock-screen invalidation are observed.
      installInputPowerLifecycleHooks()
      installScreenObservationSignals(powerMonitor, screen, screenObservation, mainLog) // lock/sleep/display drop captures
      voiceActions?.start()
      const bootWork = createBootWork() // M2-0031: non-first-paint fs work starts after the first show, under the pool cap
      bootWorkGate = bootWork
      configureSidecarRegistry(createSidecarRegistry(app.getPath('userData')))
      // M2-0518: child processes first paint does not need; the reaper spares this launch's own sidecars, the memory gate reads freemem() meanwhile.
      bootWork.run('runBootSidecarReaper', () => runBootSidecarReaper(app.getPath('userData')))
      bootWork.run('startAvailableMemorySampler', () => {
        startAvailableMemorySampler()
      }) // M2-0430: vm_stat reading for the local-model memory gate
      // M2-0033: unattended model work waits for the maintenance gate.
      startMaintenanceGate({ interactiveActive: () => localRuntime.activeStreams() + fmRuntime.activeStreams() > 0 })
      app.on('web-contents-created', (_event, contents) => {
        contents.on('input-event', (_inputEvent, input) => {
          noteUserInput(input.type)
          // M2-0431: a click or keypress in the overlay makes its reveal deliberate, never an overlay.flash.
          if (win && !win.isDestroyed() && contents === win.webContents) overlayRevealLog.input(input.type)
        })
      })
      const startSpeechPackForBoot = (): void => {
        if (speechPackDesktop) return
        speechPackDesktop = startSpeechPackDesktopFromMain({
          resourcesRoot,
          packaged: app.isPackaged,
          rootDir: userDataSpeechPackRoot(),
          fixtureWavPath: join(resourcesRoot, 'speech-pack-fixtures', 'en.wav'),
          packageRuntimeContract,
          verifiedPackageContract,
          captureActive: captureActiveForDownloads,
          captureIdentity: () => `capture:${speechPackCaptureRevision}`,
          requireAuth,
          ipcMain,
          assertMainWindow,
          sendProgress: (progress) => {
            if (win && !win.isDestroyed()) win.webContents.send(IPC.speechPackProgress, progress)
          },
          quitTrace
        })
      }
      // Speech-pack IPC must exist before the first window. Onboarding asks on first paint.
      startSpeechPackForBoot()
      // Boot each subsystem in its own try/catch so a failure in one can't silently abort the rest. Defined
      // here (ahead of its call sites) so the display-media/permission/asr-model registrations immediately
      // below — previously registered unguarded — run inside it too: a throw during any of those must not
      // take out createTray/registerShortcuts/createWindow further down the boot sequence.
      const runStep = (name: string, fn: () => void): void => {
        const run = (): void => {
          try {
            fn()
          } catch (e) {
            // console.error is a no-op in a packaged GUI build with no console — route to the real sinks so a
            // boot-step failure is actually diagnosable and shows up in the audit trail.
            mainLog.error(`[boot] ${name} failed:`, e)
            auditLog('app.error.boot_step', { step: name, message: e, recoveryStatus: 'continued' })
          }
        }
        // M2-0006: timePhase measures how long this step actually took, so a late app.stall tick can name
        // whichever one really blocked it. Boot steps run synchronously back to back with no await between
        // them, so no tick can ever fire in the middle of that sequence — only measured duration, never call
        // order, tells them apart. observability is still null for every boot step ahead of createWindow
        // (it starts inside createWindow itself); those run un-timed since no heartbeat exists yet to blame.
        if (observability) observability.timePhase(name, run)
        else run()
      }

      // Before the early onboarding window below: its renderer asks asr:bundled on mount.
      runStep('asrAssetsIpc', () => {
        const asrAssetsIpc = registerAsrAssetsIpc({
          ipcMain,
          isRecentlyRetiredOverlaySender,
          assertMainWindow,
          readBundledStatus: async () => (app.isPackaged ? importAsrAssetsReady() : asrManifestComplete(resourcesRoot)),
          getStatus: asrAssetsStatusSnapshot,
          ensureAllowed: () =>
            verifiedPackageContract.status !== 'invalid' &&
            verifiedPackageContract.profile !== 'lean' &&
            getPublishedSettingsObservation()?.readable === true &&
            resolveLocalSpeechPackPolicy(getSettings(), getAdminLocalSpeechPackPolicy()) !== 'blocked',
          ensureAssets: ensureImportAsrAssets,
          getProgress: asrAssetsProgress,
          publishProgress: publishAsrAssetsProgress,
          warn: (message, detail) => mainLog.warn(message, detail)
        })
        bootWork.run('primeAsrBundledStatus', () => asrAssetsIpc.primeBundledStatus())
      })
      if (onboardingExclusiveLive()) {
        try {
          registerIpc()
          await yieldBeforeBootWindow() // M2-0031: IPC registration, window construction and first show are separate tasks
          withBootFirstShowDeferred(createWindow)
        } catch (e) {
          mainLog.warn('[boot] FITO-185-Z early exclusive window failed:', e)
        }
      }
      await installProxyAwareFetch(bootWork) // route provider fetch through the env/OS proxy so Dust etc. work behind a corporate proxy
      // Managed egressAllowlist (docs/NETWORK-EGRESS.md): when IT names the hosts this seat may reach, refuse
      // every other host on both network stacks. Best-effort like the proxy install: a failure here must not
      // block boot, and an absent key changes nothing.
      try {
        installEgressGuard(getEgressAllowlist())
      } catch (e) {
        mainLog.warn('[net] egress guard not installed:', e)
      }
      // At boot (M2-0518, behind the first show): build the brain's match keys, connect the user's own signed-in CLI
      // (read-only detection, never an install), and when a CLI is connected warm its session.
      bootWork.run('warmCliSessions', async () => {
        void prewarmBrainMatchKeys(getSettings())
        if (await autoSelectCliSessions()) notifySettingsChanged()
        const s0 = getSettings()
        if (s0.cliConnected['claude-cli'] || s0.cliConnected['codex-cli']) {
          prewarmCli()
          // MQA-062: check the session those flags claim, once per launch (a `claude logout` between runs).
          restoreCliLimits(join(app.getPath('userData'), 'cli-limits.json')); void verifyCliSessions()
        }
      })
      // Seed an optional installer-embedded Cloudflare proxy key, once per profile, so a fresh install of
      // the default provider can answer with zero paste-a-key setup when the operator chose to embed one.
      // See embedded-cloudflare-key.ts — a no-op when no bundle was packaged.
      // M2-0518: the first-launch seed decrypts the bundle and writes the keystore, so it starts behind the first show;
      // the renderer then re-reads settings, so a seeded provider shows as ready without a relaunch.
      bootWork.run('importEmbeddedCloudflareKey', () => {
        importEmbeddedCloudflareKey()
        notifySettingsChanged()
      })
      {
        setModeSkillsOverlayRoot(join(app.getPath('userData'), 'skills-overrides'))
        const boot = getSettings()
        if (
          !boot.operatorUrl &&
          process.env.METIS_OPERATOR_URL &&
          /^https:\/\//i.test(process.env.METIS_OPERATOR_URL)
        ) {
          setSettings({ operatorUrl: process.env.METIS_OPERATOR_URL.trim() })
        }
        if (!boot.operatorIngestSecret && process.env.METIS_OPERATOR_INGEST_SECRET) {
          setSettings({ operatorIngestSecret: process.env.METIS_OPERATOR_INGEST_SECRET })
        }
      }
      // Local AI boot is readiness-only. We may warm an already-downloaded selected model after policy and
      // memory checks, but startup never provisions a model on the user's behalf.
      {
        // Warm only an eligible, downloaded model. Re-read opt-in and policy because either can change
        // while provisioning is in flight. Startup never waits for this optional work.
        const warmLocalIfReady = (): void => {
          try {
            const cur = getSettings()
            if (!speculativeLocalWorkAllowed()) return
            if (!localPrewarmEligible(cur, getAllowedProviders(), publicSettings().providerReady)) return
            if (!localModelDownloaded(cur.localLlm.modelId)) return
            void prewarmLocal(
              cur.localLlm.modelId,
              buildPrewarmMessages('warm', cur),
              speculativeLocalWorkAllowed
            ).catch((e) => mainLog.warn('[boot] local prewarm failed:', e instanceof Error ? e.message : String(e)))
          } catch (e) {
            mainLog.warn('[boot] local prewarm skipped:', e instanceof Error ? e.message : String(e))
          }
        }
        void runAsMaintenance(warmLocalIfReady)
      }
      // Windows toast attribution: a process's AppUserModelID must match the installed shortcut's AUMID
      // (electron-builder sets it to appId) or Windows silently drops native Notifications — which breaks
      // the meeting-reminder toast for portable-build and launch-at-login users (no shortcut in the launch
      // path). Set it to the exact appId, before createTray/createWindow/any Notification.
      if (process.platform === 'win32') app.setAppUserModelId('com.mantu.asktoto')
      // Windows CreateProcess searches the current working directory for a bare-name child executable
      // before it searches PATH — if AskToto is ever launched from an attacker-writable cwd, a planted
      // binary (uv/python/npm/where/tar/cmd, etc.) could get executed by any later spawn. Move cwd to our
      // own userData dir (always exists at startup; nothing in the app relies on process.cwd()) before any
      // spawn/createTray/createWindow happens, so that class of attack has nothing left to land in.
      if (process.platform === 'win32') {
        try {
          process.chdir(app.getPath('userData'))
        } catch {
          /* best-effort */
        }
      }
      bootWork.run('reconcileLaunchAtLogin', () => {
        try {
          if (reconcileLaunchAtLogin()) notifySettingsChanged()
        } catch {
          /* best-effort — never block startup */
        }
      })
      // Unpackaged (dev/QA) runs show Electron's default icon in the Dock — brand them with the Mantu M so
      // a dev window is never mistaken for "the Electron thing". Packaged builds get build/icon.png baked
      // in by electron-builder (mac .icns / win .ico) and don't need this.
      if (process.platform === 'darwin' && !app.isPackaged) {
        try {
          app.dock?.setIcon(join(__dirname, '../../build/icon.png'))
        } catch {
          /* cosmetic only */
        }
      }
      void pruneCrashLogs(app.getPath('userData')) // stale crash logs: keep the newest 5 (best-effort)
      // MQA-175: the JS-level handlers below cannot see every death. A native C++ exception — Chromium's
      // OSCrypt raising std::out_of_range on a sync-mangled encrypted file, the shape that killed six
      // consecutive launches of the shipped 1.5.4 Windows build — unwinds past V8 entirely, so nothing in
      // this process ever runs again: no crash-*.log, no audit line, no window, no dialog. Only the NEXT
      // launch can report it, and only if this one left a mark before doing the dangerous work.
      const earlyDeath = beginBootWatch(app.getPath('userData'), app.getVersion())
      // FITO-185-B: keep the process unsuspended until the 15s endBootWatch / will-quit clear runs.
      setBootPowerSaveBlock(true)
      // FITO-185-G-SHOW / G-TIMER: idempotent sentinel clear. Purpose of boot-incomplete is early death
      // BEFORE ready; once createWindow+registerIpc completed we are past the kill zone. Brain work stays
      // on the 15s timer (power-save still held until then). Multiple callers race safely.
      let bootWatchClosed = false
      const clearBootWatchOnce = (reason: string): void => {
        if (bootWatchClosed) return
        bootWatchClosed = true
        bootWork.run('clearBootWatch', () => {
          try {
            endBootWatch(app.getPath('userData'))
            auditLog('app.boot.watch_cleared', { earlyDeath: Boolean(earlyDeath), reason })
          } catch (e) {
            mainLog.warn('[boot] clearBootWatchOnce failed:', e)
          }
        })
      }
      if (earlyDeath)
        persistCrash('boot-early-death', describeEarlyDeath(earlyDeath), 'previous launch died before boot completed')
      // Never let an unhandled error crash the overlay silently — log to file, audit, write a crash dump, and
      // (for a fatal exception) offer a one-time relaunch while defaulting to keep-alive.
      process.on('uncaughtException', (err) => onFatal('uncaughtException', err))
      process.on('unhandledRejection', (reason) => onFatal('unhandledRejection', reason))
      // QA-identity builds only (compiled out of every other bundle): the packaged exit-path proof sends SIGUSR2
      // to raise a real uncaughtException through onFatal.
      if (QA_IDENTITY_BUILD) installQaFaultHook()
      // devEnv(ASKTOTO_SELFTEST) keeps self-test out of packaged builds; runSelfTest() itself refuses to run
      // unless userData is exactly the throwaway directory redirectSelfTestUserData() created (M2-0004).
      const selfTestOut = devEnv('ASKTOTO_SELFTEST')
      if (selfTestOut) {
        try {
          await runSelfTest(selfTestOut)
        } catch (e) {
          console.error('selftest failed', e)
        }
        app.quit()
        return
      }
      if (!app.isPackaged) loadDotEnv(app.getAppPath()) // dev convenience only; never read a stray .env in production
      // Remove decrypted-transcript temp copies orphaned by a previous hard-kill after first show; the sweep
      // can touch the profile filesystem and first paint does not depend on it.
      bootWork.run('sweepStaleTempFiles', sweepStaleTempFiles)
      bootWork.run('sweepAppleSpeechTemp', sweepAppleSpeechTemp) // leftover meeting speech in TMPDIR (D9-12)
      // Promote any orphaned crash-recovery drafts into real meetings BEFORE the retention sweep, so a
      // recovered meeting is visible in History and immediately subject to the same retention policy.
      // M2-0518: both read (and decrypt) the meetings root, so they start behind the first show, in this order.
      bootWork.run('recoverOrphanDrafts', () => {
        const recoveryRevision = recoveredDraftCount.revisionToken()
        return recoverOrphanDrafts(getSettings())
          .then((r) => {
            if (recoveredDraftCount.recordRecovered(recoveryRevision, r.recovered)) {
              auditLog('transcript.recovered', { recovered: r.recovered })
              publishRecoveredDraftCount()
            }
          })
          .catch(() => {
            /* best-effort — never block startup */
          })
      })
      // Auto-delete meetings past the configured retention window (off by default — see transcriptRetentionDays).
      // Runs at launch AND every 6 hours after: this overlay realistically stays up for weeks, so a launch-only
      // sweep silently stopped enforcing retention the day after boot (storage-limitation promise broken).
      const runRetentionSweep = (): Promise<void> =>
        sweepExpiredMeetings(getSettings().transcriptRetentionDays)
          .then((r) => {
            if (r.deleted > 0) {
              auditLog('transcript.deleted', { bulk: true, expired: true, deleted: r.deleted })
              // Deliberately not awaited (the sweep must not hold the interval), but the rejection is observed:
              // `void` attaches no handler, so a transient index.json write failure would escape as an
              // unhandledRejection and write a crash-*.log + an app.crash audit line for something that never
              // crashed — same shape as MQA-075. The refresh flag is re-requested by the 60s reconcile tick.
              void requestSourceRefresh(getSettings()).catch((e) =>
                mainLog.warn(
                  '[brain] source refresh after retention sweep failed:',
                  e instanceof Error ? e.message : String(e)
                )
              )
            }
          })
          .catch(() => {
            /* best-effort — never block startup or the interval */
          })
      bootWork.run('runRetentionSweep', runRetentionSweep)
      trackTimer(setInterval(() => void runRetentionSweep(), 6 * 60 * 60 * 1000))
      // Guarded like the neighboring dock.setIcon / crash-log pruning below — a throw here must never abort
      // createTray/registerShortcuts/createWindow further down the boot sequence.
      if (process.platform === 'darwin') {
        try {
          app.dock?.hide()
        } catch {
          /* best-effort — never block startup */
        }
      }

      // System-audio loopback: when the renderer calls getDisplayMedia for audio,
      // hand back the system audio loopback device (the "Them" channel) only.
      // Screenshot capture uses desktopCapturer directly, so no video track is ever returned here.
      runStep('initScreenPermission', screenPerm.initScreenPermission)
      runStep('setDisplayMediaHandler', () =>
        registerListenDisplayMedia({
          session: session.defaultSession,
          getWindow: () => win,
          isAudioArmed: () => speechCaptureGrants.isArmed(),
          acquireScreenSource: screenPerm.acquireListenScreenSource,
          denyDisplayMedia: screenPerm.DENY_DISPLAY_MEDIA,
          warn: (message) => mainLog.warn(message),
          grants: speechCaptureGrants,
          readContext: () => speechCaptureGrants.getAcceptedListenContext()
        })
      )

      // Deny every web permission by default; only the main window may use media or write sanitized clipboard text.
      runStep('permissionHandlers', () => {
        const allowExistingPermission = (wc: Electron.WebContents | null, permission: string): boolean =>
          (permission === 'media' || permission === 'clipboard-sanitized-write') && !!win && wc === win.webContents
        installInputMicPermissionHandlers({
          session: session.defaultSession,
          getWindow: () => win, isDisplayCaptureArmed: () => speechCaptureGrants.isArmed(),
          isAuthenticated: requireAuth,
          isCaptureLifecycleReady: () => inputPowerLifecycleHooksReady,
          currentContext: currentInputSessionContext,
          authority: inputSessionAuthority,
          hasMeetingCaptureRequestOwner: (webContentsId, startedAt, context, requestingUrl) =>
            meetingMicCaptureAuthority.hasPermissionRequestOwner(webContentsId, startedAt, context, requestingUrl),
          hasMeetingCaptureCheckOwner: (webContentsId, startedAt, context, requestingUrl) =>
            meetingMicCaptureAuthority.hasPermissionCheckOwner(webContentsId, startedAt, context, requestingUrl),
          claimMeetingCapturePermission: (frame) => meetingMicCaptureAuthority.claimPermissionRequest(frame),
          claimInteractiveCapturePermission: (owner) => inputSessionAuthority.claimPermissionRequest(owner),
          allowExistingPermission
        })
      })

      runStep('speechPackIpc', startSpeechPackForBoot)
      runStep('asrModelProtocol', () => {
        protocol.handle(
          'asr-model',
          createAsrModelProtocolHandler({
            resourcesRoot: resourcesRoot,
            userModelsRoot: app.isPackaged ? undefined : userDataAsrRoot(),
            resolveSpeechPackModels: asrModelProtocolSpeechPackOptions,
            readLocal: (url) => net.fetch(url)
          })
        )
      })

      // Tray and shortcuts come before the window so a failed createWindow still leaves Show/Quit.
      // Refresh a connected Dust CLI at launch, except while its token is still fresh. Not macOS-only:
      // Windows must re-mint too, or the hour-long token lapses and background paths die on 401.
      const DUST_TOKEN_FRESH_MS = 45 * 60 * 1000
      const refreshAndPersistDust = (at: string): void => {
        if (!hasApiKey('dust')) return
        const current = getSettings()
        if (Date.now() - current.dustTokenMintedAt <= DUST_TOKEN_FRESH_MS) return
        // Branches on dustSessionOrigin — see makeRefreshDustAuth's doc comment for why the two refresh paths
        // must never be mixed for one session.
        if (current.dustSessionOrigin === 'oauth') {
          void refreshDustOAuthSession()
            .then((fresh) => {
              if (fresh.ok) auditLog('dust.token.refreshed', { at })
            })
            .catch(() => {
              /* best-effort — the lazy on-401 refresh in dust.ts still covers this */
            })
          return
        }
        void refreshDustCliSession()
          .then((fresh) => {
            if (!fresh.ok || !fresh.token || !fresh.workspaceId) return
            setApiKey('dust', fresh.token)
            setSettings({
              dustWorkspaceId: fresh.workspaceId,
              dustBaseUrl: fresh.baseUrl || 'https://dust.tt',
              dustTokenMintedAt: Date.now()
            })
            auditLog('dust.token.refreshed', { at })
          })
          .catch(() => {
            /* best-effort — the lazy on-401 refresh in dust.ts still covers this */
          })
      }
      // Wrapped in runStep: refreshAndPersistDust does synchronous work (getSettings, hasApiKey) before its
      // async refreshDustCliSession() call, so an unguarded throw here would abort createTray/registerShortcuts/
      // createWindow below it — a startup Dust-refresh hiccup must never take down window creation.
      runStep('refreshDustSession', () => refreshAndPersistDust('startup'))
      // Keep the session warm for the app's whole lifetime: re-mint whenever the token passes 45 min of
      // its ~1h life, so it never expires mid-meeting and the user never sees a Dust reconnect. The
      // single-flight guard inside refreshDustCliSession makes this safe alongside the on-401 path.
      trackTimer(setInterval(() => refreshAndPersistDust('interval'), 10 * 60 * 1000))

      // License re-validation, same fire-and-forget lifetime interval as the Dust keep-warm above: skips
      // entirely unless the gate is actually on and this device is currently activated, so an unlicensed
      // build (the shipped default) never touches the network here. For an always-on machine that's
      // offline for days, this is what lands a revocation within half a day instead of waiting for the
      // renderer's own once-per-launch check (which only runs at the next relaunch).
      trackTimer(
        setInterval(
          () => {
            if (getSettings().licenseGateEnabled && getSettings().licenseValid) void heartbeat()
          },
          12 * 60 * 60 * 1000
        )
      )

      // Catch the case where encryption was already on (managed-config or a previous run) with a stale
      // plaintext graph sitting on disk since before the first settingsGet poll from the renderer.
      runStep('purgeGraphIfEncryptedAndStale', () => purgeGraphIfEncryptedAndStale('encryption-active-boot'))
      // FITO-185-X: registerIpc also stays ahead of createWindow — handlers read win/tray lazily at
      // invocation time, and first paint must not race loadURL before settings/auth IPC exists.
      runStep('registerShortcuts', registerShortcuts)
      // FITO-185-X: registerIpc BEFORE createWindow/loadURL so getSettings/authStatus/licenseGate
      // handlers exist before the renderer can invoke. FITO-185-H put IPC immediately after createWindow
      // (ahead of preprocess) but loadURL still raced first paint — that strand is the post-boot
      // "Loading" strip Tony still hits when exclusive exits or settings IPC is late.
      runStep('registerIpc', registerIpc)
      clearBootWatchOnce('registerIpc')
      await yieldBeforeBootWindow() // M2-0422: window construction is its own task
      withBootFirstShowDeferred(() => runStep('createWindow', createWindow))
      scheduleTrayAfterFirstPaint(win, () => runStep('createTray', createTray))
      bootWork.releaseAfterFirstShow(win)
      revealController.markBootComplete()
      // FITO-185-G-SHOW: createWindow completed → past kill zone; clear sentinel (brain stays on 15s).
      clearBootWatchOnce('createWindow')
      // FITO-185-G-TIMER: also setImmediate + unlock-screen so App Nap / locked-screen cannot leave
      // boot-incomplete stuck when the 15s timer is deferred.
      setImmediate(() => clearBootWatchOnce('setImmediate'))
      try {
        powerMonitor.on('unlock-screen', () => clearBootWatchOnce('unlock-screen'))
      } catch (e) {
        mainLog.warn('[boot] powerMonitor unlock-screen hook failed:', e)
      }
      await yieldToEventLoop() // M2-0422: post-window boot steps are a separate task
      // screen-preprocess documents refresh() as "Call on startup and after settings change" — only the second
      // half was ever wired, so an opted-in user got a dead fast path (and a silent cloud image upload on every
      // screen ask) for the whole session after each relaunch (MQA-178). Deliberately AFTER createWindow+registerIpc:
      // the eligibility read drags in the local-model trust probe, which must not sit on the first-paint path;
      // IPC must be live first so the renderer's getSettings() is not blocked waiting on preprocess.
      // Silent on macOS by construction: eligibility now requires the Screen Recording grant to ALREADY exist
      // (screenCaptureGranted above), so this reconcile can never be what raises the TCC prompt (MQA-209).
      bootWork.run('refreshScreenPreprocess', () => runStep('refreshScreenPreprocess', refreshScreenPreprocess))
      // Synchronous OneDrive fs work (mkdir + two writeFileSync on first run) that nothing needs before the first show:
      // saveMeeting/saveNote create the folder themselves on first use.
      bootWork.run('ensureMeetingsFolder', () =>
        runStep('ensureMeetingsFolder', () => ensureMeetingsFolder(getSettings()))
      )
      runStep('initializeImportJobs', initializeImportJobs)
      startOperatorEnrollment({
        restartRuntime: () => {
          startOperatorRuntime(() => getSettings(), operatorRuntimeHooks())
          startOperatorOverlayPoll(() => getSettings())
        },
        notifyChanged: notifySettingsChanged
      })
      startOperatorRuntime(() => getSettings(), operatorRuntimeHooks())
      startOperatorOverlayPoll(() => getSettings())
      // Import checkpoints are encrypted and main-owned. Resume after IPC registration so the hidden decoder
      // can safely report chunks as soon as it starts, without delaying first paint.
      const importRecoverRetry: { current: ReturnType<typeof setTimeout> | null } = { current: null }
      const recoverImports = (): Promise<unknown> | undefined => scheduleImportRecovery({
        signedIn: requireAuth,
        recover: () => importJobs?.recover() ?? Promise.resolve(),
        timers: backgroundTimers,
        pending: importRecoverRetry,
        warn: (message, error) => mainLog.warn(message, error),
        delayMs: 1_000,
        arm: (delayMs, onFire) => setTimeout(() => {
          onFire()
          recoverImports()
        }, delayMs)
      })
      bootWork.run('recoverImports', recoverImports)
      runStep('registerScreenListeners', registerScreenListeners)
      // Notch/menu-bar metrics for the island top clamp (MQA-275) — invalidate-on-topology-change, same
      // event set registerScreenListeners just subscribed to, plus powerMonitor resume (a notch MacBook can
      // wake docked to a different external display than it slept on). macOS-only signal; a no-op elsewhere.
      runStep('registerDisplayMetricsInvalidation', registerDisplayMetricsInvalidation)
      // Windows-only and queued post-show: on macOS this probe raises TCC and belongs in onboarding.
      if (process.platform === 'win32') {
        bootWork.run('probeScreenCapture', () =>
          runStep('probeScreenCapture', () => {
            void probeScreenCapture().catch(() => false)
          })
        )
      }
      runStep('resumeScreenRepair', screenPerm.resumeScreenRepairOnBoot) // M2-0429: the boot half of a Repair
      runStep('startMeetingNotifier', startMeetingNotifier)
      // Reconcile first: a just-installed update holds native helpers back until they re-verify.
      runStep('reconcileAfterUpdate', () => void updater.reconcileAfterUpdate(createReconcileDeps()))
      runStep('initAutoUpdate', () => updater.initAutoUpdate(() => win, updateDeps))
      // Resume durable live/backfill work and reconcile OneDrive-synced meeting files after first paint.
      // Directory scans, rather than fs.watch, are deliberate: Files On-Demand and Windows sync do not
      // reliably emit every watcher event. A one-minute cadence keeps Intelligence current without
      // depending on cloud-sync events; provider-free runs only repair already-saved local extractions.
      const BRAIN_RECONCILE_MS = 60 * 1000
      setTimeout(() => {
        // MQA-175: this timer is the boot step an unreadable `.brain` kills — it is the first thing after
        // launch that decrypts index.json. When the previous run died before boot completed, this launch
        // deliberately does not walk back into it: the brain resume and its reconcile interval are skipped
        // for this session only, so the user reaches a working app instead of a sixth silent vanish. The
        // watch is cleared in `finally` either way (FITO-185-E), so a throw from any brain step cannot leave
        // boot-incomplete.json stuck for the next launch.
        try {
          if (earlyDeath) {
            mainLog.warn(
              `[boot] safe start — skipping the brain backfill/reconcile resume: ${describeEarlyDeath(earlyDeath)}`
            )
            auditLog('app.error.early_death', { consecutive: earlyDeath.consecutive, recoveryStatus: 'safe_start' })
          } else {
            // Per-step isolation: one failing resume must not skip the remaining boot work or the finally clear.
            try {
              bootWork.run('resumeBackfillIfPending', () =>
                resumeBackfillIfPending().catch((e) => mainLog.warn('[boot] resumeBackfillIfPending failed:', e))
              )
            } catch (e) {
              mainLog.warn('[boot] resumeBackfillIfPending failed:', e)
            }
            try {
              bootWork.run('reconcileMeetingsInBackground', () =>
                reconcileMeetingsInBackground().catch((e) =>
                  mainLog.warn('[boot] reconcileMeetingsInBackground failed:', e)
                )
              )
            } catch (e) {
              mainLog.warn('[boot] reconcileMeetingsInBackground failed:', e)
            }
            // Registered here rather than alongside the timer so safe start skips the recurring brain work too,
            // not just the single resume — the reconcile tick reads the same index.json.
            trackTimer(
              setInterval(() => {
                void reconcileMeetingsInBackground().catch((e) => mainLog.warn('[brain] reconcile tick failed:', e))
              }, BRAIN_RECONCILE_MS)
            )
            // Product cadence is three named slots (06:00, 12:00, 18:00 in the user's local time), not an hourly
            // consolidation poll. Catch up if Métis was closed across a slot; then arm the next timeout.
            try {
              wireIntelligenceIndexWork()
            } catch (e) {
              mainLog.warn('[boot] wireIntelligenceIndexWork failed:', e)
            }
            try {
              bootWork.run('catchUpIntelligenceIndexIfNeeded', () =>
                catchUpIntelligenceIndexIfNeeded().catch((e) =>
                  mainLog.error('[intelligence-index] launch catch-up failed:', e)
                )
              )
            } catch (e) {
              mainLog.warn('[boot] catchUpIntelligenceIndexIfNeeded failed:', e)
            }
            try {
              scheduleIntelligenceIndex(trackTimer)
            } catch (e) {
              mainLog.warn('[boot] scheduleIntelligenceIndex failed:', e)
            }
            // Consolidation runs once per launch; the named slots own the recurring pass. Both are automatic triggers (infra/scheduler/policy.ts).
            try {
              bootWork.run('runConsolidationIfDue', () =>
                runConsolidationIfDue().catch((e) => mainLog.warn('[brain] demoted consolidation check failed:', e))
              )
            } catch (e) {
              mainLog.warn('[boot] runConsolidationIfDue failed:', e)
            }
          }
        } finally {
          // Power-save stays until here so the 15s brain step is not App-Napped; sentinel may already
          // have been cleared earlier (G-SHOW/G-TIMER) — clearBootWatchOnce is idempotent.
          setBootPowerSaveBlock(false)
          clearBootWatchOnce('mqa-175')
        }
      }, 15_000)

      app.on('activate', () => {
        if (quitTrace.quitRequested) quitTrace.mark('APP_ACTIVATE_DURING_QUIT')
        if (homeHandlesActivate()) return // G51: with Home open, the Dock brings Home forward and leaves the overlay parked
        reveal('activate', { focus: true })
        // Bar dock click still opens Settings. Hide/Island launch must stay parked
        // 8×2 — Ultron fresh userdata was 880×1017 Settings / Expand Métis.
        try {
          if (getSettings().onboardingDone && overlayActivateOpensSettings(liveOverlayLayout())) {
            sendHotkey('settings')
          }
        } catch {
          /* settings store not ready */
        }
      })
    })
    .catch((e) => {
      // console.error is a no-op in a packaged GUI build with no console — route to the real sinks (same
      // redact-before-log discipline as onFatal) so a boot failure is actually diagnosable and audited.
      const detail = e instanceof Error ? e.stack || e.message : String(e)
      mainLog.error('[boot] Métis startup failed:', redactSecrets(detail))
      auditLog('app.crash', crashDetail('boot', { message: redactSecrets(e instanceof Error ? e.message : String(e)) }))
    })
}

const quitLifecycle = installAppQuitLifecycle(app, {
  speechPackDesktop: () => speechPackDesktop,
  beginInputShutdown: () => {
    inputSessionContextRevision += 1
    inputSessionAuthority.beginShutdown()
  },
  quitTrace,
  isQuitFlushDone: () => quitFlushDone,
  markQuitFlushDone,
  meetingFlushPending: () => !quitFlushDone && recordingPowerSaveBlockerId !== null && !!win && !win.isDestroyed(),
  window: () => win,
  hotkeyChannel: IPC.hotkey,
  speechDesktop: () => speechDesktop,
  invalidateCloudSttOwner,
  shutdownInputSessions: () => {
    // Final will-quit, after any prevented before-quit flush: revoke grants, captures, owner sessions; close admission.
    hardStopInputSession('shutdown')
    inputSessionAuthority.shutdown()
    voiceActions?.dispose()
  },
  setBootPowerSaveBlock,
  endBootWatch,
  globalShortcut,
  notifTimer: () => notifTimer,
  backgroundTimers,
  observability: () => observability,
  uptime: () => process.uptime(),
  wrapLifecycleListener: (name, listener) => commandControl.wrapLifecycleListener(name, listener),
  warn: (message, error) => mainLog.warn(message, error)
})
