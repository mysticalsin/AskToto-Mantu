import {
  app,
  net,
  powerMonitor,
  shell,
  webContents,
  webFrameMain,
  type IpcMain,
  type IpcMainInvokeEvent
} from 'electron'
import { coachSwitchedOn } from '../features/live-coach/coach-gate'
import { createMainTranscriptRevision } from '../features/meetings/main-transcript-revision'
import { bindLiveTranslation } from '../features/translation/wiring'
import type { TranslationCallDeps } from '../features/translation/translation-call'
import { bindMeetingContexts, type MeetingContexts } from '../features/session-context/wiring'
import { bindTranscriptCheckpointStore } from '../features/meetings/transcript-checkpoint-binding'
import { bindMeetingEndClosure, bindOwnerRevocationClosure } from '../features/meetings/session-closure'
import { getMeetingParticipantService } from '../features/meeting-participant/runtime'
import { bindStandDownToOwnerSession } from '../features/meeting-participant/service'
import { onDraftMeetingFinalizing } from '../infra/storage/draft-transcript-write-state'
import { createLanguageChangeAudit } from '../ipc/cloud-speech-language-audit'
import { composeArtifacts } from '../features/artifacts'
import { createOutputsStalePush } from '../ipc/push-outputs-stale'
import { registerOwnerSessionIpc } from '../ipc/register-owner-session'
import { registerSignInCancelIpc } from '../ipc/sign-in-cancel-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { ensureDefaultAsrVocabularyProvider } from '../asr-vocabulary'
import { authSessionGeneration, authStatus, requireAuth } from '../auth'
import { cancelSignIn } from '../auth-sign-in-attempt'
import { auditLog, mainLog } from '../logger'
import { getResponsivenessRecorder } from '../infra/observability/responsiveness-recorder'
import { bindMeetingMicRendererReset } from '../meeting-mic-capture-authority'
import { QA_IDENTITY_BUILD } from '../qa-identity'
import { getPublishedSettingsObservation } from '../settings-observation'
import { listMeetings } from '../history-read'
import { decryptSecret, encryptSecret } from '../secrets'
import type { SpeechDesktopHooks } from '../speech-desktop-boundary'
import type { RendererResetSource } from '../features/meetings/session-closure'
import { readQuietPolicy, showQuietNotification } from '../quiet-output'
import { bootstrapAssistants } from './assistants-wiring'
import { bootstrapRoutines } from './routines-wiring'
import { bootstrapConversations } from './conversations-wiring'
import { dustConversationState } from '../llm/dust-conversation-state'
import { bootstrapDataRights } from './data-rights-wiring'
import { createProductionDataRights } from './data-rights-host'
import { bootstrapDictationMemory } from './dictation-memory-wiring'
import { bootstrapUserMemory } from './user-memory-wiring'
import { bootstrapMeetingRecord } from './meeting-record-wiring'
import { bootstrapMeetingAudio } from './meeting-audio-wiring'
import { bootstrapLiveCoach } from './live-coach-wiring'
import { readBrainRetentionPolicy } from '../brain/retention-stage'
import { bootstrapSuggestions } from './suggestions-wiring'
import { defaultResearchSources } from '../features/suggestions/default-sources'
import {
  bootstrapLiveMeetingJournal,
  localFinalJournalSink,
  localRetractJournalSink
} from './live-meeting-journal-wiring'
import type { LiveMeetingJournal } from '../features/meetings/live-meeting-journal'
import { bindMeetingSpeechInvalidation, bootstrapMeetingSpeech } from './meeting-speech-persistence-wiring'
import { bootMainMemoryPartitions } from './memory-partition-wiring'
import { createMainOwnerSessionAuthority, type OwnerSessionAuthority } from './owner-session-authority'
import { bootstrapConnectorAccounts } from '../features/connectors'
import { bootstrapHome } from '../features/home'
import { bootstrapCustomMcp } from '../features/custom-mcp'
import { bootstrapM365 } from '../features/m365'
import { openConnectorConfirmWindow } from './connector-confirm-window-wiring'

export interface OwnerSessionWiringDeps {
  ipcMain: Pick<IpcMain, 'handle' | 'on'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  currentInputSessionContext(): { authSessionGeneration: number; contextRevision: number }
  /** The Private View switch (the single authority lives in index.ts); part of the context's permission set. */
  privateView(): boolean
  /** G73: the provider seam live translation calls through (the same deps as the imported recap). */
  translationProviderDeps(): TranslationCallDeps
  /** G51: true while main holds a live listening session (the Home window's meeting cue). */
  listening(): boolean
}

export interface OwnerSessionWiring {
  readonly ownerSession: OwnerSessionAuthority
  readonly authorizeSender: AuthorizeSender
  /** Spread into `registerInputCaptureIpc`. */
  readonly inputCapture: { ownerSession: OwnerSessionAuthority; authorizeSender: AuthorizeSender }
  /** Passed to `speechDesktopBoundaryOptions`: delivered speech feeds the transcript store; language changes are audited. */
  readonly speechHooks: SpeechDesktopHooks
  /** The meeting speech policy + worker facade (kill switch, circuit breaker, invalidation, disposal). */
  readonly meetingSpeech: ReturnType<typeof bootstrapMeetingSpeech>
  /** The main-owned transcript ledger and SessionContext per meeting (G13): ask, suggest, screen and follow-up read it. */
  readonly meetingContexts: MeetingContexts['registry']
  /** G53 artifact records: producers register the real files a turn made here. */
  readonly artifacts: ReturnType<typeof composeArtifacts>
  /** CAP-30: the Ask research source (owner-opted custom MCP read tools); Ask's brain-context dispatch calls it. */
  readonly research: ReturnType<typeof bootstrapCustomMcp>['research']
}

/** The `meetingSpeechWorker` kill switch from the last published settings (managed policy is already merged in). */
function meetingSpeechWorkerEnabled(): boolean {
  const published = getPublishedSettingsObservation()
  return published ? published.readable && published.settings.meetingSpeechWorker !== false : true
}

/**
 * WP02/WP03 main wiring kept out of index.ts: the owner-session authority, its `ownerSession:status` surface and
 * shared sender authorizer, and the transcript revision store fed by delivered cloud speech. Call once from
 * registerIpc, before the speech bootstrap.
 */
export function createOwnerSessionWiring(deps: OwnerSessionWiringDeps): OwnerSessionWiring {
  const { ipcMain, assertMainWindow, currentInputSessionContext, privateView } = deps
  // The trusted speech budget must exist before any handler can save, autosave or read a meeting: without it a
  // broker-speech line is refused (fail closed). registerIpc runs before the first window shows and before any
  // boot-work job (draft recovery, retention, brain reads), so this is the earliest main seam that covers them all.
  // The bootstrap also configures the optional worker thread behind the `meetingSpeechWorker` kill switch.
  const meetingSpeech = bootstrapMeetingSpeech({
    readWorkerEnabled: meetingSpeechWorkerEnabled,
    authGeneration: authSessionGeneration,
    audit: (event, record) => auditLog(event, record),
    onWillQuit: (listener) => app.once('will-quit', listener)
  })
  const ownerSession = createMainOwnerSessionAuthority(() => currentInputSessionContext().contextRevision)
  activeOwnerSession = ownerSession
  bootMainMemoryPartitions(ownerSession) // G19: local memory is partitioned by the verified tenant and user
  const authorizeSender = registerOwnerSessionIpc({
    ipcMain,
    assertMainWindow,
    ownerSession,
    currentInputSessionContext
  })
  // The sign-in wall's "Cancel and start over": main drops the browser sign-in it is waiting on.
  registerSignInCancelIpc({ ipcMain, assertMainWindow, cancelSignIn })
  bootstrapConnectorAccounts({
    ipcMain,
    assertMainWindow,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    onWillQuit: (listener) => app.once('will-quit', listener),
    sendToWebContents: (id, channel, state) => webContents.fromId(id)?.send(channel, state),
    createConfirmWindow: openConnectorConfirmWindow
  })
  const customMcp = bootstrapCustomMcp({
    ipcMain,
    assertMainWindow,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData')
  })
  // Microsoft 365 connect (Settings only; Ask does not use it yet): the admin policy decides (default deny, decision (a)).
  bootstrapM365({
    policyAllows: customMcp.m365Allowed,
    openExternal: (url) => shell.openExternal(url),
    userDataPath: () => app.getPath('userData'),
    ownerSession,
    ipc: { ipcMain, assertMainWindow, requireAuth: () => requireAuth() }
  })
  const transcriptRevision = createMainTranscriptRevision(
    (frame) => ownerSession.current(frame),
    () => currentInputSessionContext().authSessionGeneration
  )
  // The disposers are discarded on purpose: these bindings live for the app lifetime.
  bindOwnerRevocationClosure(ownerSession, transcriptRevision.store)
  bindStandDownToOwnerSession(getMeetingParticipantService(), ownerSession) // CAP-41: sign-out withdraws the seat's intents
  bindMeetingSpeechInvalidation(ownerSession, meetingSpeech)
  bindTranscriptCheckpointStore(transcriptRevision.store)
  bindMeetingEndClosure(onDraftMeetingFinalizing, transcriptRevision.store)
  // G73: the live translation channel follows the transcript registry; it ends with the meeting or the owner session.
  const translation = bindLiveTranslation({
    providerDeps: deps.translationProviderDeps,
    readTarget: () => {
      const published = getPublishedSettingsObservation()
      return published?.readable ? published.settings.liveTranslationTarget : 'off'
    },
    frameFor: (processId, routingId) => webFrameMain.fromId(processId, routingId),
    log: (code) => mainLog.warn(code)
  })
  onDraftMeetingFinalizing((startedAt) => translation.closeMeeting(startedAt))
  ownerSession.onRevoked((ref) => translation.closeFrame(ref.frameOwner))
  // CAP-06: the journal is built after the registry, so the on-device hook resolves it on every use.
  let liveJournal: LiveMeetingJournal | null = null
  const meetingContexts = bindMeetingContexts({
    onUtterance: translation.onUtterance,
    onLocalFinal: localFinalJournalSink(() => liveJournal),
    onLocalRetract: localRetractJournalSink(() => liveJournal),
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    contextRevision: () => currentInputSessionContext().contextRevision,
    privateView,
    unsignedAllowed: () => {
      const status = authStatus()
      return !status.signedIn && !status.configured
    },
    onMeetingEnd: onDraftMeetingFinalizing,
    onDegraded: (code) => mainLog.warn('[session-context] ledger degraded', code),
    // G15: a corrected line tells the meeting's frame which delivered outputs it outdated (ids only).
    sendOutputsStale: createOutputsStalePush((processId, routingId) => webFrameMain.fromId(processId, routingId)),
    // G14 queue health lands in the G12 responsiveness recorder, resolved on every use (it is created lazily).
    queueHealth: {
      recordLatency: (id, ms) => getResponsivenessRecorder().recordLatency(id, ms),
      observePeak: (id, value) => getResponsivenessRecorder().observePeak(id, value)
    }
  })
  activeMeetingContexts = meetingContexts.registry
  // WP03 live meeting journal: one durable record per committed cloud final, behind the `liveMeetingJournal` switch.
  liveJournal = bootstrapLiveMeetingJournal({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    store: transcriptRevision.store,
    registryBindingOf: (startedAt) => meetingContexts.registry.bindingOf(startedAt),
    ownerSession,
    onMeetingEnd: onDraftMeetingFinalizing,
    readSettings: getPublishedSettingsObservation,
    userDataPath: () => app.getPath('userData'),
    authGeneration: authSessionGeneration,
    audit: (event, record) => auditLog(event, { ...record }),
    auditRecovery: (record) => auditLog('meeting.journal.recovery', { ...record }),
    currentOwnerKey: () => ownerSession.currentOwnerKey(),
    onWillQuit: (listener) => app.once('will-quit', listener)
  })
  // Temporary meeting audio (Settings > Privacy): encrypted spool while Listen runs, one careful pass after Stop, then deleted.
  bootstrapMeetingAudio({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    readSettings: getPublishedSettingsObservation,
    userDataPath: () => app.getPath('userData'),
    currentOwnerKey: () => ownerSession.currentOwnerKey(),
    audit: (record) => auditLog('meeting.audio', { ...record }),
    onWillQuit: (listener) => app.once('will-quit', listener)
  })
  // G26 dictation memory: the encrypted segment journal (single recovery) and the owned-span personal dictionary.
  const dictationMemory = bootstrapDictationMemory({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    readSettings: getPublishedSettingsObservation,
    qaIdentity: QA_IDENTITY_BUILD,
    audit: (record) => auditLog('dictation.memory', { ...record }),
    onWillQuit: (listener) => app.once('will-quit', listener)
  })
  ensureDefaultAsrVocabularyProvider()
  // G53: real files a turn produced, by artifactId; the registry is the seam producers (export, tools) register into.
  const artifacts = composeArtifacts({ ipcMain, assertMainWindow, requireAuth: () => requireAuth() })
  // G48 assistants: the sealed, owner- and tenant-scoped assistant store; built-in modes are its read-only system assistants.
  const assistants = bootstrapAssistants({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    seal: encryptSecret,
    open: decryptSecret,
    customModes: () => getPublishedSettingsObservation()?.settings.customModes ?? [],
    meetings: async () => (await listMeetings()).map((row) => ({ file: row.file, mode: row.mode })),
    audit: (record) => auditLog('assistant.store', { ...record }),
    onboardingAudit: (record) => auditLog('onboarding.interview', { ...record })
  })
  // G66 routines: the sealed, owner-scoped routine engine. Runs only while Métis is open; output goes through the quiet gate.
  bootstrapRoutines({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    seal: encryptSecret,
    open: decryptSecret,
    assistants,
    powerMonitor,
    isOnline: () => net.isOnline(),
    quietAction: () => readQuietPolicy().toast,
    notify: showQuietNotification,
    audit: (record) => auditLog('routine.engine', { ...record }),
    onWillQuit: (listener) => app.once('will-quit', listener)
  })

  // G49 conversations: sealed, owner- and tenant-scoped threads with dead-thread linkage, drafts and paged history.
  const conversations = bootstrapConversations({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    seal: encryptSecret,
    open: decryptSecret,
    assistants,
    meetings: async () => (await listMeetings()).map((row) => ({ file: row.file })),
    remote: dustConversationState,
    audit: (record) => auditLog('conversation.store', { ...record }),
    workspaceAudit: (record) => auditLog('conversation.workspace', { ...record })
  })
  // G51 Home: the window that composes the workspace, the assistants and the role cues; one entry per entry point.
  bootstrapHome({
    ipcMain,
    assertMainWindow,
    requireAuth: () => requireAuth(),
    workspace: conversations.workspace,
    conversations: conversations.service,
    assistants,
    listening: deps.listening,
    audit: (record) => auditLog('home.window', { ...record }),
    warn: (message) => mainLog.warn(message)
  })
  // G57 user memory: durable preferences and expiring project context, owner-scoped and sealed.
  const userMemory = bootstrapUserMemory({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    userDataPath: () => app.getPath('userData'),
    audit: (record) => auditLog('user.memory', { ...record })
  })
  // G78 structured meeting record: decisions, questions and actions with transcript citations and the owner's edits.
  bootstrapMeetingRecord({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    audit: (record) => auditLog('meeting.record', { ...record })
  })
  // Live coach: one routed model check, off when the organisation turned coaching off or its policy cannot be read.
  bootstrapLiveCoach({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    providerDeps: deps.translationProviderDeps,
    customMcp: { registry: customMcp.registry, service: customMcp.service },
    host: { app, ownerSession },
    coachingAllowed: () => {
      const published = getPublishedSettingsObservation()
      return (
        published?.readable === true &&
        coachSwitchedOn(published.settings) &&
        readBrainRetentionPolicy(published.settings).coaching
      )
    },
    coachingOff: () => {
      const published = getPublishedSettingsObservation()
      return published?.readable === true && !readBrainRetentionPolicy(published.settings).coaching
    }
  })

  // G67 suggestions: read-only research over already-granted sources; off until the owner turns it on, nudges only through the quiet gate.
  bootstrapSuggestions({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    seal: encryptSecret,
    open: decryptSecret,
    sources: defaultResearchSources(),
    enabled: () => getPublishedSettingsObservation()?.settings.suggestionsEnabled === true,
    notify: showQuietNotification,
    audit: (record) => auditLog('suggestion.research', { ...record })
  })

  // G82 data rights: the store inventory's erasure with receipts, the erasure fence and the export.
  const dataRights = createProductionDataRights({
    artifacts: artifacts.registry,
    assistants,
    userMemory,
    dictionary: dictationMemory
  })
  bootstrapDataRights({
    ipcMain,
    authorizeSender,
    requireAuth: () => requireAuth(),
    ownerSession,
    userDataPath: () => app.getPath('userData'),
    hasOpenSession: () => transcriptRevision.store.hasOpenSession(),
    ...dataRights,
    audit: (event, record) =>
      event === 'data.erasure' ? auditLog('data.erasure', { ...record }) : auditLog('data.export', { ...record })
  })
  return {
    ownerSession,
    authorizeSender,
    artifacts,
    research: customMcp.research,
    inputCapture: { ownerSession, authorizeSender },
    meetingSpeech,
    meetingContexts: meetingContexts.registry,
    speechHooks: {
      onSegmentDelivered: (owner, event) => {
        transcriptRevision.onSegmentDelivered(owner, event)
        meetingContexts.onSegmentDelivered(owner, event)
      },
      onLanguageChange: createLanguageChangeAudit({
        resolveOwner: (frame) => ownerSession.current(frame),
        audit: (event, record) => auditLog(event, record)
      })
    }
  }
}

/** Process-wide handle on the one authority `createOwnerSessionWiring` built, so earlier-constructed Main objects can
 *  resolve it lazily. Null before registerIpc runs. */
let activeOwnerSession: OwnerSessionAuthority | null = null

/** The live meeting-context registry, for screen observation (built earlier than registerIpc). Null before it runs. */
let activeMeetingContexts: MeetingContexts['registry'] | null = null

export function currentMeetingContexts(): MeetingContexts['registry'] | null {
  return activeMeetingContexts
}

/** The owner-session authority, or null until `createOwnerSessionWiring` has run. Resolve it on every use. */
export function currentOwnerSession(): OwnerSessionAuthority | null {
  return activeOwnerSession
}

/** What the input-session lifecycle controller needs: the lazy authority and a record of failed revocations. */
export const ownerSessionLifecycle = {
  current: currentOwnerSession,
  onRevocationError: (reason: string, errorName: string): void =>
    mainLog.error('[input-session] owner-session revocation failed', { reason, error: errorName })
}

type ResetListener = (...args: never[]) => void

/** The WebContents surface the owner-session renderer binding needs. `removeListener` lets it undo only its own listeners. */
export interface OwnerSessionRendererSource extends RendererResetSource {
  readonly id: number
  removeListener?(event: string, listener: ResetListener): unknown
}

export interface OwnerSessionRendererBinder {
  /**
   * Revokes this WebContents' owner sessions when its renderer crashes, is destroyed or replaces its main frame.
   * Returns true when the listeners are installed (or already were), false when binding failed and nothing is left
   * behind. Idempotent per object: the same WebContents never gets a second listener set.
   */
  attach(contents: OwnerSessionRendererSource): boolean
}

/**
 * Per-WebContents `revokeFrame(id, 'renderer-reset')` adapter. The authority is resolved lazily on each event, so a
 * window created before the authority exists is covered once it does. The id is captured at attach time, because
 * `webContents.id` throws after destruction and a replaced window's late events must never consult the current one.
 * Listeners survive crashes and navigations so later sessions on the same surviving WebContents are still reset; the
 * adapter removes only its own listeners when the WebContents is destroyed.
 */
export function createOwnerSessionRendererBinder(
  authority: () => Pick<OwnerSessionAuthority, 'revokeFrame'> | null,
  onError: (message: string, error: unknown) => void = () => undefined
): OwnerSessionRendererBinder {
  const attached = new WeakSet<object>()
  return {
    attach(contents) {
      if (attached.has(contents)) return true
      let id: number
      try {
        id = contents.id
      } catch (error) {
        onError('[owner-session] renderer reset binding skipped: webContents id unavailable', error)
        return false
      }
      const reset = (): void => {
        try {
          authority()?.revokeFrame(id, 'renderer-reset')
        } catch {
          /* a reset never throws into the emitter */
        }
      }
      const installed: Array<readonly [string, ResetListener]> = []
      const listeners: Array<readonly [string, ResetListener]> = [
        ['render-process-gone', reset],
        [
          'destroyed',
          () => {
            reset()
            for (const [event, listener] of installed) contents.removeListener?.(event, listener)
          }
        ],
        [
          'did-start-navigation',
          (_event: unknown, _url: unknown, isInPlace: unknown, isMainFrame: unknown) => {
            if (isMainFrame === true && isInPlace === false) reset()
          }
        ]
      ]
      try {
        for (const [event, listener] of listeners) {
          ;(contents.on as (event: string, listener: ResetListener) => unknown)(event, listener)
          installed.push([event, listener])
        }
      } catch (error) {
        for (const [event, listener] of installed) {
          try {
            contents.removeListener?.(event, listener)
          } catch {
            /* best effort: only our own listeners are touched */
          }
        }
        onError('[owner-session] renderer reset binding failed', error)
        return false
      }
      attached.add(contents)
      return true
    }
  }
}

const rendererBinder = createOwnerSessionRendererBinder(currentOwnerSession, (message, error) =>
  mainLog.error(message, error)
)

/**
 * Binds a main window's WebContents to the renderer-reset boundary: its meeting-mic grants and its owner sessions end
 * together when the renderer crashes, is destroyed or replaces its main frame.
 */
export function bindRendererResets(
  contents: Parameters<typeof bindMeetingMicRendererReset>[0] & OwnerSessionRendererSource,
  meetingMicCaptureAuthority: Parameters<typeof bindMeetingMicRendererReset>[1]
): void {
  bindMeetingMicRendererReset(contents, meetingMicCaptureAuthority)
  rendererBinder.attach(contents)
}
