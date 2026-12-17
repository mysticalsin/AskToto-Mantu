import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createSpeechPackBridge } from './speech-pack'
import { meetingPhasePreload } from './meeting-phase'
import { createFeaturePreloadApis } from './feature-apis'
import { createActivationDrop, currentWindowRole, gateMainOnlyApis } from '../shared/window-role'
import { metisPerfFlags } from '../shared/perf-onboarding-compositor'
import { createStartDenialTracker, type MeetingStartDenial } from './meeting-start-denial'
import { BRAIN_CONNECTOR_IPC } from '../shared/brain-connectors'
import { PERMISSION_HELPER_IPC, type HelperKind } from '../shared/permission-helper'
import { OVERLAY_ASK_TYPING } from '../shared/overlay-ask-typing'
import {
  ONBOARDING_WINDOW_STATE_IPC,
  ONBOARDING_WINDOW_TOGGLE_IPC,
  type OnboardingWindowState
} from '../shared/onboarding-window'
import type { CloudSttStartResult } from '../shared/cloud-stt-start'
import { OWNER_SESSION_IPC, type OwnerSessionStatus } from '../shared/contracts/owner-session'
import {
  SETTINGS_OS_STATE_IPC,
  type MeetingsFolderPickResult,
  type RetentionPreviewResult,
  type SettingsOsState,
  type SystemSettingsPane,
  type TeamFolderRefusal
} from '../shared/contracts/settings-os-state'
import {
  IPC,
  type InputSessionStart,
  type InputSessionContext,
  type InputSessionStop,
  type InputSessionResult,
  type InputSessionStopResult,
  type InputSessionRevoked,
  type MeetingMicCaptureGrant,
  type MeetingMicCaptureRevoked,
  type AskStart,
  type PublicSettings,
  type Settings,
  type HotkeyAction,
  type CaptureResult,
  type ScreenContextResult,
  type SaveMeeting,
  type SaveDraftTranscriptResult,
  type AppendMeetingJournalPayload,
  type AppendMeetingJournalResult,
  type SaveNote,
  type RecapExport,
  type MeetingSummary,
  type AnswerFeedback,
  type StreamDelta,
  type StreamDone,
  type StreamError,
  type StreamMeta,
  type TestKeyResponse,
  type DetectApiKeyResponse,
  type DustAgentsResponse,
  type DustDeviceLoginStart,
  type DustDevicePollResult,
  type CliActionResult,
  type CliInstallResult,
  type GraphStatus,
  type GraphRelated,
  type AuthStatus,
  type SignInResult,
  type CalendarTodayResult,
  type RecallReadResult,
  type RecallSetConfidentialResult,
  type PushMarkerField,
  type RecallExportPlainResult,
  type DiagnosticsExportResult,
  type RecapPdfResult,
  type UpdateCheckResult,
  type UpdateDownloadStart,
  type RecallBackfillSpeakersResult,
  type PlatformPermissions,
  type ShortcutFailure,
  type McpTestConnectionPayload,
  type McpSaveConnectionPayload,
  type McpDisconnectPayload,
  type McpPushPayload,
  type McpConnectResult,
  type McpPushResult,
  type TimeSavedRecordPayload,
  type OutlookDraftPayload,
  type OutlookEventPayload,
  type LicenseActivatePayload,
  type LicenseActivateReply,
  type LicenseStatusResult,
  type LicenseGateVerdict,
  type IdentitySnapshot,
  type MemberActivatePayload,
  type MemberActivateResult,
  type MemberLicenseStatus,
  type LicenseConfigPayload,
  type LicenseConfigResult,
  type ImportAudioPickResult,
  type ImportAudioProgress,
  type ImportAssetsProgress,
  type HistorySettled,
  type HistoryTransition,
  type AppleEngineStatus,
  type WriteupSpanPayload,
  type HistoryTrace,
  type RendererCrashReport,
  type AsrAssetsStatus,
  type ImportJobView,
  type ImportJobsSnapshot,
  type LocalModelSummary,
  type ProfileRecoveryResult,
  type ScreenCaptureCheckResult,
  type MetisCommandState,
  type MetisCommandConfirmation,
  type CommandSpeechResult,
  type CommandMicAvailabilityResult,
  type PreservedBrainIndexListResult
} from '@shared/ipc'
import type { ScreenRepairResult } from '@shared/screen-permission'
import type { RightEdgeState, RightEdgeSurfaceState } from '@shared/right-edge-state'
import type { ProviderId } from '@shared/providers'
import type { RecapStatus } from '@shared/recap-status'
import type { RecallHydration } from '@shared/recall-hydration'
import type { RecallSearchResult } from '@shared/recall-search'
import type { ExternalPreBriefPayload } from '@shared/external-prebrief'

type Unsub = () => void
function sub<T>(channel: string, cb: (payload: T) => void): Unsub {
  const listener = (_e: unknown, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const dropActivation = createActivationDrop(ipcRenderer)
let observedMeetingStartActivation: Promise<boolean> | null = null
let observedCommandMicActivation: Promise<boolean> | null = null
type TrustedDomClick = { isTrusted: boolean; composedPath(): unknown[] }
type PreloadDocument = {
  addEventListener(type: 'click', listener: (event: TrustedDomClick) => void, capture: boolean): void
  getElementById(id: string): unknown
  querySelectorAll(selector: string): { readonly length: number }
}
const preloadDocument = (globalThis as typeof globalThis & { document?: PreloadDocument }).document
if (preloadDocument) {
  preloadDocument.addEventListener(
    'click',
    (event) => {
      if (!event.isTrusted) return
      const path = event.composedPath()
      const markedStart = path.some(
        (node) =>
          node !== null &&
          typeof node === 'object' &&
          'hasAttribute' in node &&
          typeof node.hasAttribute === 'function' &&
          node.hasAttribute('data-metis-meeting-start')
      )
      const commandControl = preloadDocument.getElementById('metis-command-mic-start') as {
        id?: unknown
        tagName?: unknown
        type?: unknown
        disabled?: unknown
        isConnected?: unknown
        hasAttribute?: (name: string) => boolean
        getClientRects?: () => { readonly length: number }
      } | null
      const markedCommandMic =
        !!commandControl &&
        preloadDocument.querySelectorAll('[data-metis-command-mic-start]').length === 1 &&
        path.includes(commandControl) &&
        commandControl.id === 'metis-command-mic-start' &&
        commandControl.tagName === 'BUTTON' &&
        commandControl.type === 'button' &&
        commandControl.disabled === false &&
        commandControl.isConnected === true &&
        commandControl.hasAttribute?.('data-metis-command-mic-start') === true &&
        (commandControl.getClientRects?.().length ?? 0) > 0
      if (!markedStart) {
        observedMeetingStartActivation = dropActivation(observedMeetingStartActivation, 'meeting')
      } else {
        observedMeetingStartActivation = ipcRenderer
          .invoke(IPC.meetingStartActivationObserved)
          .then((accepted) => accepted === true)
          .catch(() => false)
      }
      if (!markedCommandMic) {
        observedCommandMicActivation = dropActivation(observedCommandMicActivation, 'command')
      } else {
        observedCommandMicActivation = ipcRenderer
          .invoke(IPC.commandMicActivationObserved)
          .then((accepted) => accepted === true)
          .catch(() => false)
      }
    },
    true
  )
}

const startDenial = createStartDenialTracker()
async function meetingStartActivationReady(): Promise<boolean> {
  const observed = observedMeetingStartActivation
  observedMeetingStartActivation = null
  if (observed && (await observed)) return true
  try {
    return (await ipcRenderer.invoke(IPC.meetingStartActivationReady)) === true
  } catch {
    return false
  }
}

function retainFeedSpeakerLabel<T>(res: T): T {
  const token = res && typeof res === 'object' ? (res as { labelToken?: unknown }).labelToken : undefined
  if (typeof token !== 'number') return res
  return { ...res, pending: ipcRenderer.invoke(IPC.speakerEmbed, { labelToken: token }) } as T
}

async function commandMicActivationReady(): Promise<boolean> {
  const observed = observedCommandMicActivation
  observedCommandMicActivation = null
  if (!observed || !(await observed)) return false
  try {
    return (await ipcRenderer.invoke(IPC.commandMicActivationReady)) === true
  } catch {
    return false
  }
}

const api = {
  ...meetingPhasePreload(sub),
  ...createSpeechPackBridge({ invoke: (channel, payload) => ipcRenderer.invoke(channel, payload), subscribe: sub }),
  ...createFeaturePreloadApis(ipcRenderer),
  getSettings: (): Promise<PublicSettings> => ipcRenderer.invoke(IPC.settingsGet),
  onSettingsChanged: (cb: () => void): Unsub => sub(IPC.settingsChanged, cb),
  /** Wave 2 — dismiss the one-shot last-failover chip after the user has seen it. */
  dismissFailoverNotice: (): Promise<{ ok: true }> => ipcRenderer.invoke(IPC.dismissFailoverNotice),
  getPermissions: (): Promise<PlatformPermissions> => ipcRenderer.invoke(IPC.permissionsGet),
  getShortcutFailures: (): Promise<ShortcutFailure[]> => ipcRenderer.invoke(IPC.shortcutFailures),
  onShortcutFailures: (cb: (f: ShortcutFailure[]) => void): Unsub => sub(IPC.shortcutFailuresChanged, cb),
  openPermissionSettings: (kind: HelperKind): Promise<void> => ipcRenderer.invoke(IPC.permissionsOpenSettings, kind),
  /** C32/G10: open the exact pane plus the guided helper beside it (pane only where there is no helper). */
  openPermissionHelper: (kind: HelperKind): Promise<boolean> => ipcRenderer.invoke(PERMISSION_HELPER_IPC.open, kind),
  /** C26: pass the one permission a row's Continue asks for; no argument asks for nothing (D1-12). */
  requestPermissionsUpfront: (kind?: 'microphone' | 'screenRecording'): Promise<PlatformPermissions> =>
    ipcRenderer.invoke(IPC.permissionsRequestUpfront, kind),
  /** HIG: Settings shows the OS login-item and notification state, and opens the pane when the OS refuses. */
  settingsOsState: (): Promise<SettingsOsState> => ipcRenderer.invoke(SETTINGS_OS_STATE_IPC.osState),
  openSystemSettings: (pane: SystemSettingsPane): Promise<void> =>
    ipcRenderer.invoke(SETTINGS_OS_STATE_IPC.openSystemSettings, pane),
  /** How many saved meetings a retention window would delete, so Settings can ask before shortening it. */
  retentionPreview: (retentionDays: number): Promise<RetentionPreviewResult> =>
    ipcRenderer.invoke(SETTINGS_OS_STATE_IPC.retentionPreview, retentionDays),
  /** M2-0429: reset only Métis's own Screen Recording entry, then relaunch (macOS). */
  repairScreenPermission: (): Promise<ScreenRepairResult> => ipcRenderer.invoke(IPC.permissionsRepairScreen),
  /** M2-0429: "It's already on" — record it and relaunch (macOS). */
  attestScreenPermission: (): Promise<void> => ipcRenderer.invoke(IPC.permissionsAttestScreen),
  /** M2-0429: show a duplicate copy listed by the diagnosis in Finder. */
  revealAppCopy: (path: string): Promise<void> => ipcRenderer.invoke(IPC.permissionsRevealCopy, path),
  screenCaptureCheck: (pass: 'probe' | 'vision'): Promise<ScreenCaptureCheckResult> =>
    ipcRenderer.invoke(IPC.screenCaptureCheck, { pass }),
  setSettings: (patch: Partial<Settings> | import('@shared/ipc').SettingsPatch): Promise<PublicSettings> =>
    ipcRenderer.invoke(IPC.settingsSet, patch),
  /** Sent only after `setSettings({ onboardingDone: true })` resolves. Never use this as a settings write. */
  onboardingEnter: (): void => ipcRenderer.send(IPC.onboardingEnter),
  /** Sent only after `setSettings({ onboardingDone: true })` resolves. Never use this as a settings write. */
  onboardingExit: (destination: 'answer' | 'settings'): void => ipcRenderer.send(IPC.onboardingExit, destination),
  recoverEncryptedProfile: (): Promise<ProfileRecoveryResult> => ipcRenderer.invoke(IPC.settingsRecoverProfile),
  setApiKey: (provider: ProviderId, key: string): Promise<{ hasKeys: Record<string, boolean> }> =>
    ipcRenderer.invoke(IPC.setApiKey, { provider, key }),
  clearApiKey: (provider: ProviderId): Promise<{ hasKeys: Record<string, boolean> }> =>
    ipcRenderer.invoke(IPC.clearApiKey, { provider }),
  /** MQA-261: put back the Cloudflare key this build shipped with, after the user removed it. */
  restoreEmbeddedCloudflareKey: (): Promise<{ ok: boolean; error?: string; hasKeys: Record<string, boolean> }> =>
    ipcRenderer.invoke(IPC.restoreEmbeddedCloudflareKey),
  testApiKey: (provider: ProviderId, key: string): Promise<TestKeyResponse> =>
    ipcRenderer.invoke(IPC.testApiKey, { provider, key }),
  detectApiKey: (key: string): Promise<DetectApiKeyResponse> => ipcRenderer.invoke(IPC.detectApiKey, { key }),
  dustListAgents: (): Promise<DustAgentsResponse> => ipcRenderer.invoke(IPC.dustListAgents),
  // Native OAuth sign-in (no CLI, no system Node.js) — begin opens the browser + returns the user code to
  // show; poll is called repeatedly at the returned interval until it resolves 'ok' with a workspace list;
  // pickWorkspace finishes the login with the chosen workspace. Tokens never cross to the renderer, and
  // neither does the device code: main keeps it and polls with its own copy, so a caller cannot complete
  // a login against a code minted out-of-band against the public WorkOS client id.
  dustLoginBegin: (): Promise<Omit<DustDeviceLoginStart, 'deviceCode'>> => ipcRenderer.invoke(IPC.dustLoginBegin),
  dustLoginPoll: (): Promise<DustDevicePollResult> => ipcRenderer.invoke(IPC.dustLoginPoll),
  dustLoginPickWorkspace: (workspaceId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.dustLoginPickWorkspace, workspaceId),
  dustLoginCancel: (): Promise<void> => ipcRenderer.invoke(IPC.dustLoginCancel),
  cliDetect: (provider: ProviderId): Promise<CliActionResult> => ipcRenderer.invoke(IPC.cliDetect, provider),
  cliSetup: (provider: ProviderId): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.cliSetup, provider),
  cliTest: (provider: ProviderId): Promise<CliActionResult> => ipcRenderer.invoke(IPC.cliTest, provider),
  cliInstall: (provider: ProviderId, onProgress: (line: string) => void): Promise<CliInstallResult> => {
    const listener = (_e: unknown, d: { provider: string; line: string }): void => {
      if (d.provider === provider) onProgress(d.line)
    }
    ipcRenderer.on(IPC.cliInstallProgress, listener)
    return ipcRenderer.invoke(IPC.cliInstall, provider).finally(() => {
      ipcRenderer.removeListener(IPC.cliInstallProgress, listener)
    })
  },
  cliLogin: (provider: ProviderId): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.cliLogin, provider),
  cliVerifySessions: (): Promise<PublicSettings> => ipcRenderer.invoke(IPC.cliVerifySessions),
  graphifyStatus: (): Promise<GraphStatus> => ipcRenderer.invoke(IPC.graphifyStatus),
  graphifyRebuild: (): Promise<GraphStatus> => ipcRenderer.invoke(IPC.graphifyRebuild),
  graphifyRelated: (file: string): Promise<GraphRelated> => ipcRenderer.invoke(IPC.graphifyRelated, file),
  graphifyOpenGraph: (): Promise<string> => ipcRenderer.invoke(IPC.graphifyOpenGraph),
  brainStatus: (): Promise<import('@shared/brain').BrainStatus | null> => ipcRenderer.invoke(IPC.brainStatus),
  brainBackfill: (): Promise<{
    queued: number
    deferred?: 'no-provider'
    preparing?: boolean
    error?: string
    recapped?: number
    upToDate?: boolean
    lastIndexedAt?: number
  }> => ipcRenderer.invoke(IPC.brainBackfill),
  brainIntelligencePass: (): Promise<{
    queued: number
    deferred?: 'no-provider'
    preparing?: boolean
    error?: string
    upToDate?: boolean
  }> => ipcRenderer.invoke(IPC.brainIntelligencePass),
  brainOpenDashboard: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(IPC.brainOpenDashboard),
  // MI-2.5 Fix F: `error` is set (queued: 0) when a purge failure aborts the rebuild before it starts.
  brainRebuildAll: (opts?: { preserveUnreadable?: boolean }): Promise<{ queued: number; error?: string }> =>
    ipcRenderer.invoke(IPC.brainRebuildAll, opts),
  // MI-2.5 review round 3: user-invoked recovery from a durable correction-journal corruption lock —
  // clears the sentinel so corrections resume (the quarantined copy is left for inspection). `cleared`
  // is false when there was no lock to clear.
  brainClearJournalCorruption: (): Promise<{ ok: boolean; cleared?: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainClearJournalCorruption),
  brainRead: (): Promise<import('@shared/brain').BrainRead> => ipcRenderer.invoke(IPC.brainRead),
  // Canonical people/account names only — feeds the ASR entity-casing bias (lib/entity-casing.ts).
  brainEntityNames: (): Promise<import('@shared/ipc').BrainEntityNamesResult> =>
    ipcRenderer.invoke(IPC.brainEntityNames),
  authStatus: (): Promise<AuthStatus> => ipcRenderer.invoke(IPC.authStatus),
  signIn: (): Promise<SignInResult> => ipcRenderer.invoke(IPC.authSignIn),
  signOut: (): Promise<void> => ipcRenderer.invoke(IPC.authSignOut),
  calendarToday: (tz: string): Promise<CalendarTodayResult> => ipcRenderer.invoke(IPC.calendarToday, tz),
  teamsPullTranscripts: (days?: number): Promise<import('@shared/ipc').TeamsTranscriptPullResult> =>
    ipcRenderer.invoke(IPC.teamsPullTranscripts, days),
  onExternalPreBrief: (cb: (payload: ExternalPreBriefPayload) => void): Unsub => sub(IPC.externalPreBrief, cb),
  onMeetingRecordPrompt: (
    cb: (payload: import('@shared/meeting-record-prompt').MeetingRecordPromptPayload) => void
  ): Unsub => sub(IPC.meetingRecordPrompt, cb),
  parakeetStatus: (): Promise<{ ready: boolean; addonError: string | null }> => ipcRenderer.invoke(IPC.parakeetStatus),
  parakeetEnsure: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(IPC.parakeetEnsure),
  parakeetFeed: (
    samples: Float32Array,
    speaker: string,
    startedAt?: number,
    partial?: boolean,
    language?: string
  ): Promise<string | { text: string; name?: string; echo?: boolean; separation?: 'warming' | 'unavailable' }> =>
    ipcRenderer
      .invoke(IPC.parakeetFeed, {
        samples,
        speaker,
        startedAt,
        ...(partial ? { partial: true } : {}),
        ...(language ? { language } : {})
      })
      .then(retainFeedSpeakerLabel),
  onParakeetProgress: (cb: (pct: number) => void): (() => void) => {
    const h = (_e: unknown, d: { pct: number }): void => cb(d.pct)
    ipcRenderer.on(IPC.parakeetProgress, h)
    return () => ipcRenderer.removeListener(IPC.parakeetProgress, h)
  },
  appleSpeechFeed: (
    samples: Float32Array,
    speaker: string,
    startedAt?: number,
    partial?: boolean,
    language?: string
  ): Promise<string | { text: string; name?: string; echo?: boolean; separation?: 'warming' | 'unavailable' }> =>
    ipcRenderer
      .invoke(IPC.appleSpeechFeed, {
        samples,
        speaker,
        startedAt,
        ...(partial ? { partial: true } : {}),
        ...(language ? { language } : {})
      })
      .then(retainFeedSpeakerLabel),
  // Cloud STT live WS (main-side Nova-3). Credentials never enter the renderer.
  cloudSttStart: (opts: {
    provider: string
    asrLanguage?: string
    pinnedLang?: string | null
    profileName?: string
    meetingId?: string
    captureId?: string
  }): Promise<CloudSttStartResult> => ipcRenderer.invoke(IPC.cloudSttStart, opts),
  cloudSttStop: (opts?: { force?: boolean; captureId?: string }): Promise<{ timedOut: boolean }> =>
    ipcRenderer.invoke(IPC.cloudSttStop, opts),
  cloudSttPush: (samples: Float32Array, speaker: 'you' | 'them', captureId?: string): Promise<void> =>
    ipcRenderer.invoke(IPC.cloudSttPush, { samples, speaker, captureId }),
  cloudSttUpdateLang: (asrLanguage: string, pinnedLang?: string | null, captureId?: string): Promise<void> =>
    ipcRenderer.invoke(IPC.cloudSttUpdateLang, { asrLanguage, pinnedLang, captureId }),
  onCloudSttFinal: (
    cb: (line: { speaker: 'you' | 'them'; text: string; name: string; language?: string; id: string }) => void
  ): (() => void) => {
    const h = (_e: unknown, line: Parameters<typeof cb>[0]): void => cb(line)
    ipcRenderer.on(IPC.cloudSttFinal, h)
    return () => ipcRenderer.removeListener(IPC.cloudSttFinal, h)
  },
  onCloudSttError: (
    cb: (message: string, info?: { channel: 'you' | 'them'; recovering: boolean }) => void
  ): (() => void) => {
    const h = (_e: unknown, d: { message?: string; channel?: unknown; recovering?: unknown } | string): void => {
      if (typeof d === 'string') return cb(d)
      const channel = d?.channel === 'you' || d?.channel === 'them' ? d.channel : null
      cb(d?.message || 'Cloud STT error', channel ? { channel, recovering: d?.recovering === true } : undefined)
    }
    ipcRenderer.on(IPC.cloudSttError, h)
    return () => ipcRenderer.removeListener(IPC.cloudSttError, h)
  },
  onCloudSttTrackRecovered: (cb: (channel: 'you' | 'them') => void): (() => void) => {
    const h = (_e: unknown, d: { channel?: unknown }): void => {
      if (d?.channel === 'you' || d?.channel === 'them') cb(d.channel)
    }
    ipcRenderer.on(IPC.cloudSttTrackRecovered, h)
    return () => ipcRenderer.removeListener(IPC.cloudSttTrackRecovered, h)
  },
  onCloudSttInterim: (cb: (channel: 'you' | 'them', text: string) => void): (() => void) => {
    const h = (_e: unknown, d: { channel: 'you' | 'them'; text: string }): void => cb(d.channel, d.text)
    ipcRenderer.on(IPC.cloudSttInterim, h)
    return () => ipcRenderer.removeListener(IPC.cloudSttInterim, h)
  },
  // Speaker Intelligence's engine-independent embedding tap (see IPC.speakerEmbed's own comment) — the
  // Whisper path's equivalent of the label ride-along parakeetFeed/appleSpeechFeed carry for free.
  // echo:true → renderer drops the already-committed THEM line (operator loopback bleed).
  speakerEmbed: (
    samples: Float32Array,
    speaker: string,
    startedAt?: number
  ): Promise<{ name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }> =>
    ipcRenderer.invoke(IPC.speakerEmbed, { samples, speaker, startedAt }),

  ask: (req: AskStart): Promise<void> => ipcRenderer.invoke(IPC.askStart, req),
  cancel: (id: string): Promise<void> => ipcRenderer.invoke(IPC.askCancel, id),
  // "New chat": resets main-owned conversation state (server-side Dust conversation + follow-up-memory
  // idle clock). Callers clear the renderer-side history refs themselves.
  resetAskContext: (): Promise<void> => ipcRenderer.invoke(IPC.askResetContext),
  answerCacheStats: (): Promise<import('@shared/ipc').GeneralAnswerCacheStats> =>
    ipcRenderer.invoke(IPC.answerCacheStats),
  answerCacheClear: (): Promise<void> => ipcRenderer.invoke(IPC.answerCacheClear),
  capture: (scope?: unknown): Promise<CaptureResult> => ipcRenderer.invoke(IPC.captureScreen, scope),
  prewarmCapture: (): Promise<void> => ipcRenderer.invoke(IPC.prewarmCapture),
  // Fast-path for a screen-ask: main's fresh on-device description of the screen, or null to capture first.
  screenContext: (): Promise<ScreenContextResult> => ipcRenderer.invoke(IPC.screenContext),
  armAudio: (on: boolean, purpose?: 'self-test'): Promise<boolean> => ipcRenderer.invoke(IPC.armAudio, on, purpose),
  saveTranscript: (m: SaveMeeting): Promise<{ path: string }> => ipcRenderer.invoke(IPC.saveTranscript, m),
  // Periodic crash-recovery snapshot of an in-progress meeting — fire-and-forget, best-effort.
  saveDraftTranscript: (m: SaveMeeting): Promise<SaveDraftTranscriptResult> =>
    ipcRenderer.invoke(IPC.saveDraftTranscript, m),
  // Live meeting journal: one durable record per committed cloud final. Fire-and-forget; never gates capture.
  appendMeetingJournal: (p: AppendMeetingJournalPayload): Promise<AppendMeetingJournalResult> =>
    ipcRenderer.invoke(IPC.appendMeetingJournal, p),
  preserveDraftTranscript: (startedAt: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(IPC.preserveDraftTranscript, { startedAt }),
  discardDraftTranscript: (startedAt: number): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.discardDraftTranscript, { startedAt }),
  discardSavedTranscript: (
    startedAt: number,
    title: string,
    path?: string
  ): Promise<{ ok: boolean; error?: string; deletedPaths?: string[] }> =>
    ipcRenderer.invoke(IPC.discardSavedTranscript, { startedAt, title, ...(path ? { path } : {}) }),
  recoveredDraftCount: (): Promise<{ count: number; revision: number }> => ipcRenderer.invoke(IPC.recoveredDraftCount),
  onTranscriptsRecovered: (cb: (payload: { count: number; revision: number }) => void): Unsub =>
    sub(IPC.transcriptsRecovered, cb),
  saveNote: (n: SaveNote): Promise<{ path: string }> => ipcRenderer.invoke(IPC.saveNote, n),
  // Import audio file: pick → hand off to the main-owned background job. The overlay never receives raw audio bytes.
  importAudioPick: (): Promise<ImportAudioPickResult> => ipcRenderer.invoke(IPC.importAudioPick),
  importAudioDrop: (files: unknown[]): Promise<ImportAudioPickResult> => {
    const paths: string[] = []
    for (const file of files) {
      try {
        const path = webUtils.getPathForFile(file as never)
        if (path) paths.push(path)
      } catch {
        /* skip a file the OS will not reveal */
      }
    }
    return ipcRenderer.invoke(IPC.importAudioOffer, { paths })
  },
  importAudioStart: (token: string): Promise<ImportJobView> => ipcRenderer.invoke(IPC.importAudioStart, { token }),
  importAudioStartBatch: (tokens: string[]): Promise<ImportJobView[]> =>
    ipcRenderer.invoke(IPC.importAudioStartBatch, { tokens }),
  importJobsList: (): Promise<ImportJobsSnapshot> => ipcRenderer.invoke(IPC.importJobsList),
  importJobCancel: (jobId: string): Promise<void> => ipcRenderer.invoke(IPC.importJobCancel, { jobId }),
  importJobResume: (jobId: string): Promise<ImportJobView> => ipcRenderer.invoke(IPC.importJobResume, { jobId }),
  importJobRemove: (jobId: string): Promise<void> => ipcRenderer.invoke(IPC.importJobRemove, { jobId }),
  onImportAudioProgress: (cb: (d: ImportAudioProgress) => void): Unsub => sub(IPC.importAudioProgress, cb),
  onImportAssetsProgress: (cb: (d: ImportAssetsProgress) => void): Unsub => sub(IPC.importAssetsProgress, cb),
  answerFeedback: (f: AnswerFeedback): Promise<void> => ipcRenderer.invoke(IPC.answerFeedback, f),
  exportRecapJson: (markdown: string): Promise<RecapExport> => ipcRenderer.invoke(IPC.exportRecapJson, markdown),
  /** Never saves a folder Métis cannot write to: the reason comes back for Settings to show inline. */
  pickFolder: (): Promise<MeetingsFolderPickResult<PublicSettings>> => ipcRenderer.invoke(IPC.pickFolder),
  addTeamTranscriptFolder: (): Promise<PublicSettings | TeamFolderRefusal> =>
    ipcRenderer.invoke(IPC.addTeamTranscriptFolder),
  removeTeamTranscriptFolder: (folder: string): Promise<PublicSettings> =>
    ipcRenderer.invoke(IPC.removeTeamTranscriptFolder, folder),
  // shell.openPath resolves to '' on success or a non-empty OS error string on failure — callers need the
  // string to surface a failure (e.g. a deleted/unmounted meetings folder), not just fire-and-forget it.
  openMeetingsFolder: (): Promise<string> => ipcRenderer.invoke(IPC.openPath),
  openBrainForClaude: (): Promise<{ ok: boolean; path: string }> => ipcRenderer.invoke(IPC.openBrainForClaude),
  recallList: (trace?: HistoryTrace): Promise<MeetingSummary[]> => ipcRenderer.invoke(IPC.recallList, trace),
  recallSearch: (q: string): Promise<RecallSearchResult> => ipcRenderer.invoke(IPC.recallSearch, q),
  onMemoryPartitionChanged: (cb: () => void): Unsub => sub(IPC.memoryPartitionChanged, cb),
  recallOpen: (file: string): Promise<string> => ipcRenderer.invoke(IPC.recallOpen, file),
  recallRead: (file: string): Promise<RecallReadResult> => ipcRenderer.invoke(IPC.recallRead, file),
  // An explicit recallRead/recallOpen downloading one cloud-only meeting: hydrating, then done or failed.
  // LEAD_ACTION: M2-0032 consumes the hydration progress event and MeetingSummary.notDownloaded
  onRecallHydration: (cb: (d: RecallHydration) => void): Unsub => sub(IPC.recallHydration, cb),
  // User-initiated decrypted markdown copy of ONE saved meeting (native save dialog in main). Exists so
  // external tools (e.g. Claude local ingesting into the second brain) can read a meeting even when
  // at-rest encryption is on.
  recallExportPlain: (file: string): Promise<RecallExportPlainResult> =>
    ipcRenderer.invoke(IPC.recallExportPlain, file),
  diagnosticsExport: (): Promise<DiagnosticsExportResult> => ipcRenderer.invoke(IPC.diagnosticsExport),
  // title is shown in the native confirm dialog the main process pops up before deleting; optional.
  recallDelete: (file: string, title?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.recallDelete, file, title),
  // Fix an auto-generated title after the fact. Never renames the file on disk — only the in-file
  // frontmatter `title:` + H1 heading (and the index.md row, in plaintext mode).
  recallRename: (file: string, title: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.recallRename, { file, title }),
  // Edit a saved meeting's recap ("## Notes & follow-ups") after the fact. Rewrites only that section in
  // place (frontmatter + full transcript untouched); never renames the file. Preserves the file's own
  // encrypted/plaintext state.
  recallUpdateRecap: (
    file: string,
    recap: string,
    recapStatus?: RecapStatus
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.recallUpdateRecap, { file, recap, recapStatus }),
  // Task MI-5: flag/unflag a saved meeting as confidential — excludes it from every published wiki
  // surface (main/brain/publish.ts). Rewrites only the frontmatter block; never renames the file.
  recallSetConfidential: (file: string, confidential: boolean): Promise<RecallSetConfidentialResult> =>
    ipcRenderer.invoke(IPC.recallSetConfidential, { file, confidential }),
  // MQA-092: record that this exact recap payload already reached the CRM, in the meeting's own
  // frontmatter, so a relaunch cannot re-arm "Push to CRM" and file a duplicate record.
  recallSetCrmPushed: (file: string, key: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.recallSetCrmPushed, { file, key }),
  recallSetPushMarker: (file: string, field: PushMarkerField, key: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.recallSetPushMarker, { file, field, key }),
  // Speaker Intelligence: manually (re)trigger the Teams-transcript speaker-name backfill for a past
  // meeting (see main/graph-transcript.ts). `named` is how many lines got a resolved name; 0 is a normal
  // non-error outcome (no Teams transcript existed/matched yet).
  recallBackfillSpeakers: (file: string): Promise<RecallBackfillSpeakersResult> =>
    ipcRenderer.invoke(IPC.recallBackfillSpeakers, { file }),
  // Delete every saved meeting + the knowledge graph. Main pops its own (extra-emphatic) confirm dialog.
  recallDeleteAll: (): Promise<{
    ok: boolean
    deleted: number
    failed?: string[]
    skipped?: string[]
    error?: string
  }> => ipcRenderer.invoke(IPC.recallDeleteAll),
  preservedBrainIndexesList: (): Promise<PreservedBrainIndexListResult> =>
    ipcRenderer.invoke(IPC.brainPreservedIndexesList),
  preservedBrainIndexRestore: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainPreservedIndexRestore, { id }),
  preservedBrainIndexDelete: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainPreservedIndexDelete, { id }),
  // 90-Second Debrief: append the off-record gut-read to a saved meeting (basename only).
  debriefSave: (file: string, text: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.debriefSave, { file, text }),
  // Commitment settlement: mark a ledger promise kept/broken (or reopen). Deal = display name.
  brainCommitmentSettle: (
    deal: string,
    text: string,
    status: 'open' | 'kept' | 'broken'
  ): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(IPC.brainCommitmentSettle, { deal, text, status }),
  // Deal outcome: mark a deal open/won/lost (or reopen). dealSlug = display name, slugified in main.
  brainSetDealOutcome: (dealSlug: string, outcome: 'open' | 'won' | 'lost'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainSetDealOutcome, { dealSlug, outcome }),
  // Correction engine (Task MI-2): rename/merge/unmerge/field-pin/commitment-reject. All five take
  // entity SLUGS (the immutable join key), never display names — the caller already has them from a
  // brain:read/brainEntityNames response.
  // asrSkipped/reason: the rename itself succeeded, but the alsoFixAsr pair couldn't be represented as
  // a live-transcript ASR correction (e.g. a name over the 80-char cap) — surfaced so MI-3's UI can say so.
  brainEntityRename: (
    kind: import('@shared/brain').EntityKind,
    id: string,
    newName: string,
    alsoFixAsr?: boolean
  ): Promise<{ ok: boolean; error?: string; asrSkipped?: boolean; reason?: string }> =>
    ipcRenderer.invoke(IPC.brainEntityRename, { kind, id, newName, alsoFixAsr }),
  // seq (Task MI-3): the appended entity_merge journal entry's own sequence number, handed straight to
  // brainEntityUnmerge for the record page's post-merge "Undo" affordance.
  brainEntityMerge: (
    kind: import('@shared/brain').EntityKind,
    fromId: string,
    intoId: string
  ): Promise<{ ok: boolean; error?: string; seq?: number }> =>
    ipcRenderer.invoke(IPC.brainEntityMerge, { kind, fromId, intoId }),
  brainEntityUnmerge: (targetSeq: number): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainEntityUnmerge, { targetSeq }),
  brainEntityUpdateField: (
    kind: import('@shared/brain').EntityKind,
    id: string,
    field: string,
    value: unknown
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainEntityUpdateField, { kind, id, field, value }),
  brainCommitmentReject: (
    personSlug: string,
    text: string,
    dealSlug?: string
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.brainCommitmentReject, { personSlug, dealSlug, text }),
  // Task MI-3: read-only. `file` is a saved meeting's basename — returns the stored MeetingExtraction, or
  // null when the brain hasn't ingested/extracted that meeting yet (also null while signed out).
  brainMeetingExtraction: (file: string): Promise<import('@shared/brain').MeetingExtraction | null> =>
    ipcRenderer.invoke(IPC.brainMeetingExtraction, { file }),
  // Task MI-3: aggregated needs-attention queue (lint contradictions, AMBIGUOUS fields, contradicted pins).
  brainAttention: (): Promise<import('@shared/ipc').BrainAttentionResult> => ipcRenderer.invoke(IPC.brainAttention),
  lastMeetingStartDenial: (): MeetingStartDenial | null => startDenial.last(),
  setListeningState: async (on: boolean, startedAt?: number): Promise<boolean> => {
    if (on && !startDenial.note(await meetingStartActivationReady())) return false
    return ipcRenderer.invoke(IPC.listeningState, { on, startedAt })
  },
  meetingMicAdmission: (startedAt: number): Promise<MeetingMicCaptureGrant | null> =>
    ipcRenderer.invoke(IPC.meetingMicAdmission, { startedAt }),
  confirmMeetingMicCapture: (captureId: string, startedAt: number): Promise<boolean> =>
    ipcRenderer.invoke(IPC.meetingMicCaptureConfirm, { captureId, startedAt }),
  releaseMeetingMicCapture: (captureId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.meetingMicCaptureRelease, { captureId }),
  getInputSessionContext: (): Promise<InputSessionContext | null> => ipcRenderer.invoke(IPC.inputSessionContext),
  getOwnerSessionStatus: (): Promise<OwnerSessionStatus> => ipcRenderer.invoke(OWNER_SESSION_IPC.status),
  startInputSession: (request: InputSessionStart, context: InputSessionContext): Promise<InputSessionResult> =>
    ipcRenderer.invoke(IPC.inputSessionStart, { input: request, context }),
  confirmInputSession: (sessionId: string, context: InputSessionContext): Promise<boolean> =>
    ipcRenderer.invoke(IPC.inputSessionConfirm, { sessionId, context }),
  stopInputSession: (request: InputSessionStop, context: InputSessionContext): Promise<InputSessionStopResult> =>
    ipcRenderer.invoke(IPC.inputSessionStop, { ...request, context }),
  onInputSessionRevoked: (cb: (event: InputSessionRevoked) => void): Unsub => sub(IPC.inputSessionRevoked, cb),
  onMeetingMicCaptureRevoked: (cb: (event: MeetingMicCaptureRevoked) => void): Unsub =>
    sub(IPC.meetingMicCaptureRevoked, cb),
  commandMicActivationReady,
  commandMicAvailability: (): Promise<CommandMicAvailabilityResult> => ipcRenderer.invoke(IPC.commandMicAvailability),
  commandSpeechStart: (sessionId: string): Promise<CommandSpeechResult> =>
    ipcRenderer.invoke(IPC.commandSpeechStart, { sessionId }),
  commandSpeechFrame: (sessionId: string, sequence: number, samples: Float32Array): Promise<CommandSpeechResult> =>
    ipcRenderer.invoke(IPC.commandSpeechFrame, { sessionId, sequence, samples }),
  commandSpeechFinish: (sessionId: string, frameCount: number): Promise<CommandSpeechResult> =>
    ipcRenderer.invoke(IPC.commandSpeechFinish, { sessionId, frameCount }),
  commandSpeechCancel: (sessionId: string): Promise<CommandSpeechResult> =>
    ipcRenderer.invoke(IPC.commandSpeechCancel, { sessionId }),
  asrBundled: (): Promise<boolean> => ipcRenderer.invoke(IPC.asrBundled),
  asrAssetsStatus: (): Promise<AsrAssetsStatus> => ipcRenderer.invoke(IPC.asrAssetsStatus),
  asrAssetsEnsure: (): Promise<AsrAssetsStatus> => ipcRenderer.invoke(IPC.asrAssetsEnsure),

  // Métis Local (on-device LLM): readiness plus start/retry. Local AI `enabled` is routing only —
  // this does not require toggling it on.
  localModelsList: (): Promise<LocalModelSummary[]> => ipcRenderer.invoke(IPC.localModelsList),
  localModelsEnsure: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.localModelsEnsure),
  // MQA-247: the high-accuracy transcription model, fetched on demand rather than shipped (1.61 GB would
  // put the installer over GitHub's 2 GiB per-asset limit). Paths never cross this boundary — the renderer
  // gets readiness, a status word, a fraction, and the byte count it must show before asking for consent.
  asrModelState: (): Promise<{
    status: string
    progress: number
    error?: string
    ready: boolean
    bytes: number
    available?: boolean
  }> => ipcRenderer.invoke(IPC.asrModelState),
  asrModelFetch: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.asrModelFetch),
  asrModelRemove: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.asrModelRemove),
  // Fire-and-forget KV-cache warm (PLAN.md §4.4). With no text, main warms from its own live transcript ledger.
  localPrewarm: (text?: string, purpose?: 'summary'): Promise<void> =>
    ipcRenderer.invoke(IPC.localPrewarm, text === undefined ? { live: true } : purpose ? { text, purpose } : { text }),
  localAppleEngineStatus: (): Promise<AppleEngineStatus> => ipcRenderer.invoke(IPC.localAppleEngineStatus),
  // Content-free post-meeting latency span (M2-0430): a span name and a millisecond count, nothing else.
  reportWriteupSpan: (report: WriteupSpanPayload): Promise<void> => ipcRenderer.invoke(IPC.writeupSpan, report),
  resize: (height: number, width?: number): Promise<void> => ipcRenderer.invoke(IPC.windowResize, { height, width }),
  windowMode: (mode: 'bar' | 'settings' | 'surface'): Promise<void> => ipcRenderer.invoke(IPC.windowMode, mode),
  setOverlayPinned: (on: boolean): Promise<void> => ipcRenderer.invoke(IPC.overlayPin, on === true),
  windowMoveBy: (dx: number, dy: number, end?: boolean) => ipcRenderer.invoke(IPC.windowMoveBy, { dx, dy, end }),
  setOverlayAirClickThrough: (air: boolean) => ipcRenderer.invoke(IPC.windowAirClickThrough, air === true),
  // A click or the Ask hotkey. Main shows and focuses the overlay. No text crosses this call.
  focusOverlayForTyping: (): Promise<void> => ipcRenderer.invoke(OVERLAY_ASK_TYPING),
  minimize: (narrow: boolean): Promise<void> => ipcRenderer.invoke(IPC.windowMinimize, narrow),
  // Auto-hide: pin the overlay to the top-center of its current display (grows downward from the top
  // edge). Fire-and-forget; never shows/focuses the window, so the foreground app keeps focus.
  anchorTop: (): Promise<void> => ipcRenderer.invoke(IPC.windowAnchorTop),
  // Auto-hide reveal: widen the window back to the full bar width after the peek narrowed it.
  revealWidth: (): Promise<void> => ipcRenderer.invoke(IPC.windowRevealWidth),
  // `parked`: main already parked the window itself, so the page must render its rest surface.
  onOverlayCursorHover: (
    cb: (d: { hovering: boolean; restoredFromParkedRail?: boolean; parked?: boolean }) => void
  ): Unsub => sub(IPC.overlayCursorHover, cb),
  // Right edge (M2-0202): the page reports its surface and pins; main answers, and later pushes, its surface.
  reportRightEdgeState: (state: RightEdgeState): Promise<RightEdgeSurfaceState> =>
    ipcRenderer.invoke(IPC.rightEdgeState, state),
  onRightEdgeSurface: (cb: (surface: RightEdgeSurfaceState) => void): Unsub => sub(IPC.rightEdgeSurface, cb),
  parkAfterHide: (force = false): Promise<void> => ipcRenderer.invoke(IPC.overlayParkAfterHide, force === true),
  reportHistorySettled: (settled: HistorySettled): Promise<void> => ipcRenderer.invoke(IPC.historySettled, settled),
  reportHistoryTransition: (transition: HistoryTransition): Promise<void> =>
    ipcRenderer.invoke(IPC.historyTransition, transition),
  reportCrash: (report: RendererCrashReport): Promise<void> => ipcRenderer.invoke(IPC.rendererCrash, report),
  hide: (): Promise<void> => ipcRenderer.invoke(IPC.windowHide),
  toggle: (): Promise<void> => ipcRenderer.invoke(IPC.windowToggle),
  quit: (): Promise<void> => ipcRenderer.invoke(IPC.windowQuit),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke(IPC.windowMinimizeOs),
  toggleOnboardingWindowed: (): Promise<OnboardingWindowState> => ipcRenderer.invoke(ONBOARDING_WINDOW_TOGGLE_IPC),
  getOnboardingWindowed: (): Promise<OnboardingWindowState> => ipcRenderer.invoke(ONBOARDING_WINDOW_STATE_IPC),
  relaunch: (): Promise<void> => ipcRenderer.invoke(IPC.windowRelaunch),
  quitFlushDone: (): void => ipcRenderer.send(IPC.quitFlushDone),

  onDelta: (cb: (d: StreamDelta) => void): Unsub => sub(IPC.streamDelta, cb),
  onDone: (cb: (d: StreamDone) => void): Unsub => sub(IPC.streamDone, cb),
  onError: (cb: (d: StreamError) => void): Unsub => sub(IPC.streamError, cb),
  onMeta: (cb: (d: StreamMeta) => void): Unsub => sub(IPC.streamMeta, cb),
  onHotkey: (cb: (a: HotkeyAction | 'quit-flush') => void): Unsub => sub(IPC.hotkey, cb),
  // Command authority is main-owned. The renderer only observes sanitized state and returns its opaque pair.
  onMetisCommandState: (cb: (state: MetisCommandState) => void): Unsub => sub(IPC.metisCommandState, cb),
  confirmMetisCommand: (
    confirmation: MetisCommandConfirmation
  ): Promise<{ ok: boolean; reason?: string; outcome?: string }> =>
    ipcRenderer.invoke(IPC.metisCommandConfirm, confirmation),
  cancelMetisCommand: (
    cancellation: Omit<MetisCommandConfirmation, 'argsHash'>
  ): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke(IPC.metisCommandCancel, cancellation),

  onUpdateAvailable: (cb: (d: { version?: string; notes?: string }) => void): Unsub => sub(IPC.updateAvailable, cb),
  onUpdateReady: (cb: (d: { version?: string; notes?: string }) => void): Unsub => sub(IPC.updateDownloaded, cb),
  onUpdateProgress: (cb: (d: { percent?: number }) => void): Unsub => sub(IPC.updateProgress, cb),
  // A download that was already running died. Without this the Settings row keeps a progress bar that
  // will never move again and hides its own download-page fallback.
  onUpdateError: (cb: (d: { message?: string }) => void): Unsub => sub(IPC.updateError, cb),
  // Settings "Update now" → start the in-app download; progress/ready arrive via onUpdateProgress/onUpdateReady.
  downloadUpdate: (): Promise<UpdateDownloadStart> => ipcRenderer.invoke(IPC.updateDownload),
  // Manual releases-feed check for Settings → About → Updates (works on every build, incl. unsigned mac).
  checkForUpdate: (): Promise<UpdateCheckResult> => ipcRenderer.invoke(IPC.updateCheck),
  onConsentObjection: (cb: (d: { locale: string; phrase: string; source: string }) => void): Unsub =>
    sub(IPC.consentObjection, cb),
  notifyConsentRecordingStopped: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.consentNotifyStopped),

  openMailDraft: (input: { subject: string; body: string }): Promise<{ via: 'outlook' | 'mail'; copied: boolean }> =>
    ipcRenderer.invoke(IPC.openMailDraft, input),
  recapPdf: (input: { markdown: string; title?: string }): Promise<RecapPdfResult> =>
    ipcRenderer.invoke(IPC.recapPdf, input),
  mcpTestConnection: (payload: McpTestConnectionPayload): Promise<McpConnectResult> =>
    ipcRenderer.invoke(IPC.mcpTestConnection, payload),
  mcpSaveConnection: (payload: McpSaveConnectionPayload): Promise<McpConnectResult> =>
    ipcRenderer.invoke(IPC.mcpSaveConnection, payload),
  mcpDisconnect: (payload: McpDisconnectPayload): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.mcpDisconnect, payload),
  mcpPush: (payload: McpPushPayload): Promise<McpPushResult> => ipcRenderer.invoke(IPC.mcpPush, payload),
  brainOdooConnect: (payload: {
    baseUrl: string
    database: string
    login: string
    apiKey: string
  }): Promise<McpConnectResult> => ipcRenderer.invoke(BRAIN_CONNECTOR_IPC.odooConnect, payload),
  brainCustomConnect: (payload: {
    label: string
    endpointUrl: string
    apiKey: string
    authHeaderName: string
    commandArgv: string[]
    commandConfirmed: boolean
    connectionId?: string
  }): Promise<McpConnectResult & { connections?: import('@shared/mcp-connections').McpConnection[] }> =>
    ipcRenderer.invoke(BRAIN_CONNECTOR_IPC.customConnect, payload),
  timeSavedRead: (): Promise<{
    savedMinutes: number
    byKind: Record<'note-taking' | 'second-brain' | 'email-summary' | 'mcp-push', number>
    events: number
    recent: Array<{
      kind: 'note-taking' | 'second-brain' | 'email-summary' | 'mcp-push'
      timestamp: number
      estimatedMinutes: number
      connector?: 'bidstack' | 'plane' | 'clickup' | 'outlook' | 'none'
    }>
  }> => ipcRenderer.invoke(IPC.timeSavedRead),
  timeSavedRecord: (payload: TimeSavedRecordPayload): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.timeSavedRecord, payload),
  outlookWriteStatus: (): Promise<{ signedIn: boolean; canDraft: boolean; canEvent: boolean }> =>
    ipcRenderer.invoke(IPC.outlookWriteStatus),
  outlookCreateDraft: (
    payload: OutlookDraftPayload
  ): Promise<{ ok: boolean; error?: string; needsConsent?: boolean }> =>
    ipcRenderer.invoke(IPC.outlookCreateDraft, payload),
  outlookCreateEvent: (
    payload: OutlookEventPayload
  ): Promise<{ ok: boolean; error?: string; needsConsent?: boolean }> =>
    ipcRenderer.invoke(IPC.outlookCreateEvent, payload),
  mcpWriteTargets: (): Promise<
    Array<{ ready: boolean; intent: string; action: string; label: string; reason?: string }>
  > => ipcRenderer.invoke(IPC.mcpWriteTargets),

  operatorOpen: (): Promise<void> => ipcRenderer.invoke(IPC.operatorOpen),
  // Operator seat license (METIS-OP-1) pairing; an empty licenseKey clears an activated license.
  operatorLicenseActivate: (payload: {
    licenseKey: string
  }): Promise<{ ok: boolean; error?: string; jti?: string; last4?: string; expiresAt?: number }> =>
    ipcRenderer.invoke(IPC.operatorLicenseActivate, payload),
  operatorStatus: (): Promise<{
    configured: boolean
    fundedProviders?: string[]
    tier: 'metis' | 'metis-light' | null
    entitlements: Record<string, boolean> | null
    licenseLast4: string
    licenseExpiresAt: number | null
    integrations: Array<{ id: string; kind: string; label: string; hasCredential: boolean; last4: string }>
    mcpServers: Array<{ id: string; kind: string; label: string; tools: string[] }>
  }> => ipcRenderer.invoke(IPC.operatorStatus),
  operatorReportingStatus: (): Promise<{
    status: 'off-by-policy' | 'pending' | 'enrolled' | 'revoked'
    origin: 'admin' | 'sso' | 'token' | null
    state: 'unenrolled' | 'enrolled' | 'revoked'
  }> => ipcRenderer.invoke(IPC.operatorReportingStatus),
  licenseActivate: (payload: LicenseActivatePayload): Promise<LicenseActivateReply> =>
    ipcRenderer.invoke(IPC.licenseActivate, payload),
  licenseStatus: (): Promise<LicenseStatusResult> => ipcRenderer.invoke(IPC.licenseStatus),
  licenseGate: (): Promise<LicenseGateVerdict> => ipcRenderer.invoke(IPC.licenseGate),
  cloudflareConnect: (): Promise<{ ok: boolean; href?: string; error?: string }> =>
    ipcRenderer.invoke(IPC.cloudflareConnect),
  identitySnapshot: (): Promise<IdentitySnapshot> => ipcRenderer.invoke(IPC.identitySnapshot),
  memberLicenseActivate: (payload: MemberActivatePayload): Promise<MemberActivateResult> =>
    ipcRenderer.invoke(IPC.memberLicenseActivate, payload),
  memberLicenseDeactivate: (): Promise<MemberLicenseStatus> => ipcRenderer.invoke(IPC.memberLicenseDeactivate),
  memberLicenseStatus: (): Promise<MemberLicenseStatus> => ipcRenderer.invoke(IPC.memberLicenseStatus),
  memberLicenseVerifyCached: (): Promise<MemberLicenseStatus> => ipcRenderer.invoke(IPC.memberLicenseVerifyCached),
  memberLicenseImportFile: (): Promise<MemberActivateResult> => ipcRenderer.invoke(IPC.memberLicenseImportFile),
  licenseConfig: (payload: LicenseConfigPayload): Promise<LicenseConfigResult> =>
    ipcRenderer.invoke(IPC.licenseConfig, payload)
}

contextBridge.exposeInMainWorld('toto', gateMainOnlyApis(currentWindowRole(), api))

const metisPerf = metisPerfFlags(process.env, process.argv)
if (metisPerf) contextBridge.exposeInMainWorld('metisPerf', metisPerf)

export type TotoApi = typeof api
