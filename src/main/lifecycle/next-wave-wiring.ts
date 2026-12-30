/**
 * Main-process wiring for Metis Next-Wave capabilities (Tracks B, C, D):
 * - Opt-in loopback Local MCP Server + 1-click AI client installer
 * - HMAC-signed Meeting Lifecycle Webhooks + Voice-to-CLI/Webhook command router
 * - Opt-in Phone Wi-Fi QR Companion feeding captures directly into Voice Memos
 * - Opt-in OS-level Call Detection & 5-state Smart Auto-Stop (consent-first)
 * - Custom Recap Templates, Smart Auto-Filing Rules, Meeting Continuation, Voice Memos & Daily Digest
 * - Read-only external history importers (Zoom, transcript/audio folders, dictation archives)
 * - GDPR-safe AX Active-Speaker + Hungarian speaker attribution helper
 * - 500ms Main-Thread Stall Monitor, generation-fenced Power Transition Coordinator & Time Machine cache exclusion
 */
import { isMeetingPausedNow } from './meeting-phase-wiring'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { powerMonitor, type BrowserWindow, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type { Settings } from '@shared/ipc'
import type { PersonEntity } from '@shared/brain'
import type { LocalMcpStatus, MeetingWebhookConfig, MeetingWebhookEvent, VoiceCommandRoute } from '@shared/local-tools'
import {
  DEFAULT_MEETING_DETECTION_CONFIG,
  type AutoStopReason,
  type MeetingDetectionConfig
} from '@shared/meeting-workflows'
import { enqueueIngest } from '../brain/ingest'
import { decryptSecret, encryptSecret } from '../secrets'
import { loadDeal, loadEntitySlugs, loadPerson } from '../brain/store'
import { isUsersEntry } from '../brain/who-said'
import type { ExternalPreBriefEnrichment } from '../calendar/external-prebrief'
import { getLatestMeetingAlertCalendar, parseCalendarStartMs } from '../calendar/meeting-alert'
import { listMeetings, readMeetings } from '../history-read'
import { spokenWordCount } from '../features/meetings/legacy-transcript'
import { resolveMeetingsFolder } from '../transcripts'
import {
  saveImportedTranscripts,
  saveImportedZoomMeetings,
  type ImportedMeetingDeps
} from '../features/import/save-imported-meetings'
import { canRetainImportedTranscript } from '../import-retention-policy'
import { isErasureFenced } from '../memory-partition/erasure-fence'
import { localMark } from '../memory-partition/item-owner'
import { saveMeeting } from '../transcripts'
import { presentOpenDialogOverOverlay } from '../import-audio'
import {
  detectMcpClients,
  installMcpClient,
  refreshMcpClients,
  uninstallMcpClient
} from '../features/local-mcp/mcp-client-installer'
import { LocalMcpServer } from '../features/local-mcp/mcp-server'
import { offerDetectedCall } from '../features/meetings/call-offer'
import { createAutoFilingRuleStore } from '../features/meetings/meeting-auto-filer'
import { continueMeetingFile, saveScratchpadToMeetingFile } from '../features/meetings/meeting-continuation'
import { createMeetingDetector } from '../features/meetings/meeting-detector'
import { createRecapTemplateStore } from '../features/meetings/recap-templates'
import {
  createSmartAutoStopController,
  resolveLinkedCalendarWindow,
  subscribeMeetingSpeechActivity,
  type LinkedCalendarWindow
} from '../features/meetings/smart-auto-stop-controller'
import { openWindowTitles } from '../open-window-titles'
import { noteCallWindowTitles } from '../recording-invite'
import {
  buildDailyDigest,
  meetingsOfDay,
  localDay,
  type DigestDictationItem,
  type DigestMeetingItem
} from '../features/memos/daily-digest'
import { createVoiceMemoStore } from '../features/memos/voice-memo-store'
import { PhoneCompanionLanServer } from '../features/phone-companion/lan-server'
import {
  extractActiveSpeakersFromAxTree,
  fuseSpeakerIdentity,
  type FuseSpeakerIdentityInput,
  type FuseSpeakerIdentityResult
} from '../features/speaker-attribution/ax-active-speaker'
import { MeetingWebhookOutbox } from '../features/webhooks/meeting-webhooks'
import { dispatchVoiceCommand, matchVoiceCommandRoute } from '../features/webhooks/voice-command-router'
import { createMainStallMonitor } from '../infra/scheduler/main-stall-monitor'
import { startMeetingDetectPoll } from '../infra/scheduler/meeting-detect-poll'
import { startSmartAutoStopPoll } from '../infra/scheduler/smart-auto-stop-poll'
import { registerExternalImportIpc } from '../ipc/external-import-ipc'
import { readDictationDatabase } from '../features/import/read-dictation-database'
import { registerLocalToolsIpc } from '../ipc/local-tools-ipc'
import { registerMeetingWorkflowsIpc } from '../ipc/meeting-workflows-ipc'
import { gateOverlaySender, type AuthorizeSender, type SenderEventLike } from '../ipc/sender-auth'
import { excludeSpeechCachesFromBackup } from '../speech-cache-exclusion'
import { createPowerTransitionCoordinator } from './power-transition'

export interface NextWaveWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth: () => boolean
  userDataDir: string
  /** The app's own secret sealing (`encryptSecret` / `decryptSecret`). */
  seal: (plain: string) => Buffer
  open: (sealed: Buffer) => string
  getMainWindow: () => BrowserWindow | null
  isListening: () => boolean
  listSavedMeetings: (day: string) => Promise<DigestMeetingItem[]>
  searchMeetings: (query: string, limit?: number) => Promise<unknown>
  getMeeting: (id: string) => Promise<unknown>
  searchBrain: (query: string, limit?: number) => Promise<unknown>
  getPersonBrief: (name: string) => Promise<unknown>
  listCommitments: (status?: string, limit?: number) => Promise<unknown>
  listDictations: (limit?: number) => Promise<DigestDictationItem[]>
  onResumeRecovery?: () => Promise<void> | void
  stopListening?: (reason: AutoStopReason) => void | Promise<void>
  notify?: (title: string, body: string) => void
  getForegroundTitle?: () => string | null
  probeOpenWindowTitles?: () => Promise<readonly string[] | null> | readonly string[] | null
  getLinkedCalendar?: (sessionStartedAt: number) => LinkedCalendarWindow | null
  smartAutoStopIntervalMs?: number
  now?: () => number
  logWarn?: (msg: string, detail?: unknown) => void
  logError?: (msg: string, detail?: unknown) => void
  /** Writers for imported transcripts and Zoom recordings; without them nothing is saved. */
  importedMeetings?: Pick<
    ImportedMeetingDeps,
    'getSettings' | 'saveMeeting' | 'enqueueIngest' | 'accountMark' | 'erased'
  >
}

export interface NextWaveRuntime {
  getPreBriefEnrichment: () => Promise<ExternalPreBriefEnrichment>
  emitWebhookEvent: (event: MeetingWebhookEvent, payload: Record<string, unknown>) => Promise<void>
  tryDispatchVoiceCommand: (utterance: string) => Promise<{ matched: boolean; text?: string; error?: string }>
  fuseMeetingSpeakers: (input: FuseSpeakerIdentityInput) => FuseSpeakerIdentityResult
  extractAxSpeakers: typeof extractActiveSpeakersFromAxTree
  getStallDiagnostics: () => ReturnType<ReturnType<typeof createMainStallMonitor>['getDiagnostics']>
  noteListening: (listening: boolean) => void
  noteSpeechActivity: (atMs?: number) => void
  dispose: () => Promise<void>
}

export interface PersistedJsonStore<T> {
  read: () => Promise<T>
  write: (value: T) => Promise<void>
}

export interface JsonStoreFs {
  mkdir: typeof mkdir
  open: typeof open
  readFile: typeof readFile
  rename: typeof rename
  unlink: typeof unlink
  sleep?: (ms: number) => Promise<void>
}

const DEFAULT_JSON_STORE_FS: JsonStoreFs = {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_MAX_ATTEMPTS = 4

async function renameWithRetry(from: string, to: string, fsOps: JsonStoreFs): Promise<void> {
  let lastErr: unknown
  const wait = fsOps.sleep ?? DEFAULT_JSON_STORE_FS.sleep!
  for (let attempt = 0; attempt < RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      await fsOps.rename(from, to)
      return
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (attempt === RENAME_MAX_ATTEMPTS - 1 || !code || !RETRYABLE_RENAME_CODES.has(code)) {
        throw err
      }
      await wait(30 * (attempt + 1))
    }
  }
  throw lastErr
}

export function createJsonStore<T>(
  filePath: string,
  fallback: () => T,
  fsOps: JsonStoreFs = DEFAULT_JSON_STORE_FS
): PersistedJsonStore<T> {
  let writeSeq = 0
  let writeQueue: Promise<void> = Promise.resolve()
  return {
    async read(): Promise<T> {
      try {
        const raw = await fsOps.readFile(filePath, 'utf8')
        return JSON.parse(raw) as T
      } catch {
        return fallback()
      }
    },
    write(value: T): Promise<void> {
      const task = writeQueue
        .catch(() => undefined)
        .then(async () => {
          await fsOps.mkdir(dirname(filePath), { recursive: true })
          const tmpPath = `${filePath}.${process.pid}.${++writeSeq}.${randomUUID().slice(0, 8)}.tmp`
          const payload = JSON.stringify(value, null, 2)
          let handle: Awaited<ReturnType<typeof open>> | null = null
          let promoted = false
          try {
            handle = await fsOps.open(tmpPath, 'w', 0o600)
            await handle.writeFile(payload, 'utf8')
            await handle.sync()
            await handle.close()
            handle = null
            await renameWithRetry(tmpPath, filePath, fsOps)
            promoted = true
          } finally {
            if (handle) await handle.close().catch(() => undefined)
            if (!promoted) await fsOps.unlink(tmpPath).catch(() => undefined)
          }
        })
      writeQueue = task.catch(() => undefined)
      return task
    }
  }
}

export function bootNextWaveRuntime(deps: NextWaveWiringDeps): NextWaveRuntime {
  const dataRoot = join(deps.userDataDir, 'metis-workflows')
  const webhookStore = createJsonStore<MeetingWebhookConfig[]>(join(dataRoot, 'webhooks.json'), () => [])
  const webhookSecrets = createJsonStore<Record<string, string>>(join(dataRoot, 'webhook-secrets.json'), () => ({}))
  const voiceRouteStore = createJsonStore<VoiceCommandRoute[]>(join(dataRoot, 'voice-routes.json'), () => [])
  const detectConfigStore = createJsonStore<MeetingDetectionConfig>(join(dataRoot, 'meeting-detection.json'), () => ({
    ...DEFAULT_MEETING_DETECTION_CONFIG
  }))
  const importedHashesStore = createJsonStore<string[]>(join(dataRoot, 'imported-hashes.json'), () => [])

  const outbox = new MeetingWebhookOutbox({ filePath: join(dataRoot, 'webhook-outbox.json') })
  const templates = createRecapTemplateStore(join(dataRoot, 'recap-templates.json'))
  const autoFiler = createAutoFilingRuleStore(join(dataRoot, 'auto-filing-rules.json'))
  // Always sealed, whatever the transcript setting says: no other program reads this file.
  const voiceMemos = createVoiceMemoStore(join(dataRoot, 'voice-memos.json'), {
    cipher: {
      encrypt: (plain) => deps.seal(plain).toString('base64'),
      decrypt: (sealed) => deps.open(Buffer.from(sealed, 'base64'))
    }
  })
  // In the background: a file that cannot be sealed now stays as it is and is tried again at the next start.
  void voiceMemos.sealPlainFile().catch(() => deps.logWarn?.('[voice-memos] the file could not be sealed yet'))
  const detector = createMeetingDetector()

  let detectConfigCache: MeetingDetectionConfig = { ...DEFAULT_MEETING_DETECTION_CONFIG }
  const detectConfigReady = detectConfigStore.read().then((cfg) => {
    detectConfigCache = { ...DEFAULT_MEETING_DETECTION_CONFIG, ...cfg }
  })
  let detectConfigWriteChain: Promise<unknown> = Promise.resolve()

  const defaultGetLinkedCalendar = (sessionStartedAt: number): LinkedCalendarWindow | null => {
    const snap = getLatestMeetingAlertCalendar()
    if (!snap || snap.events.length === 0) return null
    return resolveLinkedCalendarWindow(snap.events, sessionStartedAt, (raw) => parseCalendarStartMs(raw, snap.timeZone))
  }

  const smartAutoStop = createSmartAutoStopController({
    getConfig: () => detectConfigCache,
    isListening: () => deps.isListening(),
    isPaused: isMeetingPausedNow,
    // The same probe is the evidence of which meeting this recording is.
    probeOpenWindowTitles: async () => {
      const titles = await (deps.probeOpenWindowTitles ?? openWindowTitles)()
      noteCallWindowTitles(titles)
      return titles
    },
    getForegroundTitle: deps.getForegroundTitle,
    getLinkedCalendar: deps.getLinkedCalendar ?? defaultGetLinkedCalendar,
    stopListening: (reason) => deps.stopListening?.(reason),
    notify: deps.notify,
    logWarn: deps.logWarn,
    now: deps.now
  })
  const unsubscribeSpeech = subscribeMeetingSpeechActivity((atMs) => smartAutoStop.noteSpeechActivity(atMs))

  const buildDigestForDate = async (date?: string) => {
    const iso = date || localDay(new Date())
    const [meetings, memos, dictations] = await Promise.all([
      deps.listSavedMeetings(iso),
      voiceMemos.list().catch(() => []),
      deps.listDictations(100).catch(() => [])
    ])
    return buildDailyDigest({ date: iso, meetings, memos, dictations })
  }

  const mcpServer = new LocalMcpServer({
    providers: {
      search_meetings: ({ query, limit }) => deps.searchMeetings(query, limit),
      get_meeting: ({ id }) => deps.getMeeting(id),
      list_dictations: ({ limit }) => deps.listDictations(limit),
      list_memos: ({ limit }) => voiceMemos.list(limit),
      get_daily_digest: ({ date }) => buildDigestForDate(date),
      search_brain: ({ query, limit }) => deps.searchBrain(query, limit),
      get_person_brief: ({ name }) => deps.getPersonBrief(name),
      list_commitments: ({ status, limit }) => deps.listCommitments(status, limit)
    }
  })

  const phoneServer = new PhoneCompanionLanServer({
    onCapture: async (capture) => {
      const text = capture.text.trim()
      if (!text) return
      await voiceMemos.create({
        title: capture.kind === 'memo' ? 'Phone voice memo' : 'Phone dictation',
        transcript: text,
        durationSec: Math.round((capture.durationMs ?? 0) / 1000),
        source: 'phone',
        tags: ['phone', capture.kind]
      })
    }
  })

  const mcpSpec = () => ({ url: mcpServer.getUrl(), bearerToken: mcpServer.getToken() })

  // A start makes a new key: the programs set up earlier get it, or they would be refused.
  const startMcpServer = async (port?: number): Promise<void> => {
    if (mcpServer.isRunning()) return
    await mcpServer.start(port)
    await refreshMcpClients(mcpSpec())
  }

  const resolveMcpStatus = async (): Promise<LocalMcpStatus> => ({
    enabled: mcpServer.isRunning(),
    port: mcpServer.getPort(),
    url: mcpServer.getUrl(),
    tokenPreview: mcpServer.isRunning() ? mcpServer.getTokenPreview() : '',
    clients: await detectMcpClients(undefined, mcpServer.isRunning() ? mcpSpec() : undefined)
  })

  registerLocalToolsIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    localMcp: {
      getStatus: resolveMcpStatus,
      async setEnabled(enabled, port) {
        if (enabled) {
          await startMcpServer(port)
        } else if (mcpServer.isRunning()) {
          await mcpServer.stop()
        }
        return resolveMcpStatus()
      },
      async installClient(clientId) {
        await startMcpServer()
        const res = await installMcpClient(clientId, mcpSpec())
        return { status: await resolveMcpStatus(), backupPath: res.backupPath }
      },
      async uninstallClient(clientId) {
        const res = await uninstallMcpClient(clientId)
        return { status: await resolveMcpStatus(), backupPath: res.backupPath }
      }
    },
    webhooks: {
      list: () => webhookStore.read(),
      async save(input) {
        const list = await webhookStore.read()
        const id = input.id ?? randomUUID()
        const secretRef = input.secretRef || `whsec_${id.slice(0, 8)}`
        if (input.secret) {
          const secrets = await webhookSecrets.read()
          secrets[secretRef] = input.secret
          await webhookSecrets.write(secrets)
        }
        const record: MeetingWebhookConfig = {
          id,
          name: input.name,
          url: input.url,
          secretRef,
          events: input.events,
          enabled: input.enabled
        }
        const next = list.filter((w) => w.id !== id).concat(record)
        await webhookStore.write(next)
        return record
      },
      async remove(id) {
        const list = await webhookStore.read()
        const next = list.filter((w) => w.id !== id)
        if (next.length === list.length) return false
        await webhookStore.write(next)
        return true
      },
      async test(id) {
        const list = await webhookStore.read()
        const hook = list.find((w) => w.id === id)
        if (!hook) return null
        const secrets = await webhookSecrets.read()
        const secret = secrets[hook.secretRef] || ''
        return outbox.sendTest(hook, {
          secret,
          fetchImpl: (u, init) => fetch(u, init)
        })
      },
      listDeliveries: () => outbox.listDeliveries()
    },
    voiceRoutes: {
      list: () => voiceRouteStore.read(),
      async save(input) {
        const list = await voiceRouteStore.read()
        const id = input.id ?? randomUUID()
        const record: VoiceCommandRoute = {
          id,
          triggerPhrase: input.triggerPhrase,
          targetKind: input.targetKind,
          target: input.target,
          enabled: input.enabled
        }
        const next = list.filter((r) => r.id !== id).concat(record)
        await voiceRouteStore.write(next)
        return record
      },
      async remove(id) {
        const list = await voiceRouteStore.read()
        const next = list.filter((r) => r.id !== id)
        if (next.length === list.length) return false
        await voiceRouteStore.write(next)
        return true
      }
    },
    phoneCompanion: {
      getStatus: () => phoneServer.getStatus(),
      setEnabled: (enabled, port) => (enabled ? phoneServer.start(port) : phoneServer.stop()),
      rotatePin: () => phoneServer.rotatePin()
    }
  })

  registerMeetingWorkflowsIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    getDetectionConfig: async () => {
      await detectConfigReady
      await detectConfigWriteChain.catch(() => undefined)
      detectConfigCache = { ...DEFAULT_MEETING_DETECTION_CONFIG, ...(await detectConfigStore.read()) }
      return detectConfigCache
    },
    updateDetectionConfig: (patch) => {
      const nextWrite = detectConfigWriteChain
        .catch(() => undefined)
        .then(async () => {
          await detectConfigReady
          detectConfigCache = { ...detectConfigCache, ...patch }
          await detectConfigStore.write(detectConfigCache)
          detectPoll.sync()
          smartAutoStopPoll.sync()
          return detectConfigCache
        })
      detectConfigWriteChain = nextWrite
      return nextWrite
    },
    detector,
    templates,
    autoFiler,
    continueMeeting: (input) =>
      continueMeetingFile(input.filePath, {
        transcript: input.transcript,
        scratchpadNotes: input.scratchpadNotes,
        durationMin: input.durationMin,
        continuedAt: input.continuedAt
      }),
    saveScratchpadNotes: (input) => saveScratchpadToMeetingFile(input.filePath, input.notes, input.timestamp),
    voiceMemos,
    getDigestSources: async (date) => {
      const [meetings, dictations] = await Promise.all([
        deps.listSavedMeetings(date),
        deps.listDictations(100).catch(() => [])
      ])
      return { meetings, dictations }
    }
  })

  const rememberHashes = async (hashes: string[]): Promise<void> => {
    if (hashes.length === 0) return
    const existing = new Set(await importedHashesStore.read())
    for (const h of hashes) existing.add(h)
    await importedHashesStore.write([...existing])
  }
  const importedMeetings: ImportedMeetingDeps | undefined = deps.importedMeetings && {
    ...deps.importedMeetings,
    rememberHashes,
    signedIn: deps.requireAuth,
    logWarn: (message, detail) => deps.logWarn?.(message, detail)
  }

  registerExternalImportIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    pickDirectory: async (title) => {
      const win = deps.getMainWindow()
      const res = await presentOpenDialogOverOverlay(win, {
        title,
        properties: ['openDirectory']
      })
      return res.canceled ? null : (res.filePaths[0] ?? null)
    },
    pickArchiveFile: async (title) => {
      const win = deps.getMainWindow()
      const res = await presentOpenDialogOverOverlay(win, {
        title,
        properties: ['openFile'],
        filters: [{ name: 'Dictation Archive', extensions: ['sqlite', 'db', 'json', 'csv'] }]
      })
      return res.canceled ? null : (res.filePaths[0] ?? null)
    },
    sqliteReader: readDictationDatabase,
    recordingImportBlocked: () =>
      importedMeetings !== undefined && !canRetainImportedTranscript(importedMeetings.getSettings()),
    getExistingHashes: async () => new Set(await importedHashesStore.read()),
    persistZoomMeetings: async (items) =>
      importedMeetings ? saveImportedZoomMeetings(importedMeetings, items) : { failed: items.length },
    persistTranscripts: async (items) =>
      importedMeetings ? saveImportedTranscripts(importedMeetings, items) : { failed: items.length },
    persistDictations: async (items) => {
      const memos = await voiceMemos.createMany(
        items.map((item) => ({
          title: item.appName ? `Imported dictation (${item.appName})` : 'Imported dictation',
          transcript: item.text,
          durationSec: 0,
          source: 'desktop',
          tags: ['imported', 'dictation'],
          createdAt: item.createdAt
        }))
      )
      await rememberHashes(items.filter((_, i) => memos[i]).map((item) => item.contentHash))
      return { failed: memos.filter((memo) => !memo).length }
    }
  })

  const detectPoll = startMeetingDetectPoll({
    isEnabled: () => detectConfigCache.autoDetectCalls,
    isListening: () => deps.isListening(),
    poll: () =>
      offerDetectedCall({
        detector,
        getConfig: () => detectConfigCache,
        isSignedIn: deps.requireAuth,
        isListening: () => deps.isListening(),
        probeOpenWindowTitles: deps.probeOpenWindowTitles ?? openWindowTitles,
        getLinkedCalendar: (now) => (deps.getLinkedCalendar ?? defaultGetLinkedCalendar)(now),
        notify: deps.notify
      }),
    onError: (err) => deps.logWarn?.('[call-detect] poll failed', err instanceof Error ? err.message : String(err))
  })

  const smartAutoStopPoll = startSmartAutoStopPoll({
    intervalMs: deps.smartAutoStopIntervalMs,
    isEnabled: () => detectConfigCache.smartAutoStop,
    isListening: () => deps.isListening(),
    poll: async () => {
      await smartAutoStop.poll()
    },
    onError: (err) => deps.logWarn?.('[smart-auto-stop] poll failed', err instanceof Error ? err.message : String(err))
  })

  void detectConfigReady.then(() => {
    detectPoll.sync()
    smartAutoStopPoll.sync()
  })

  const stallMonitor = createMainStallMonitor({
    onStall: (ev) => {
      if (ev.severity === 'error') deps.logError?.(`[stall-monitor] main thread stall ${ev.lagMs}ms`)
      else deps.logWarn?.(`[stall-monitor] main thread lag ${ev.lagMs}ms`)
    }
  })
  stallMonitor.start()

  const powerCoordinator = createPowerTransitionCoordinator({
    onSuspend: () => stallMonitor.pause(),
    onResume: async (ctx) => {
      stallMonitor.resume()
      if (!ctx.isStale()) await deps.onResumeRecovery?.()
    },
    onLockScreen: () => stallMonitor.pause(),
    onUnlockScreen: () => stallMonitor.resume()
  })
  const detachPower = powerCoordinator.attach(powerMonitor)

  void excludeSpeechCachesFromBackup({ userDataDir: deps.userDataDir }).catch(() => undefined)

  return {
    async getPreBriefEnrichment(): Promise<ExternalPreBriefEnrichment> {
      const [tpls, rules, memos] = await Promise.all([
        templates.list().catch(() => []),
        autoFiler.list().catch(() => []),
        voiceMemos.list(25).catch(() => [])
      ])
      return { templates: tpls, filingRules: rules, memos }
    },
    async emitWebhookEvent(event, payload): Promise<void> {
      const [hooks, secrets] = await Promise.all([webhookStore.read(), webhookSecrets.read()])
      const created = await outbox.enqueue(event, payload, hooks)
      if (created.length === 0) return
      await outbox.flushOnce({
        fetchImpl: (u, init) => fetch(u, init),
        resolveSecret: (ref) => secrets[ref] ?? ''
      })
    },
    async tryDispatchVoiceCommand(utterance): Promise<{ matched: boolean; text?: string; error?: string }> {
      const routes = await voiceRouteStore.read()
      const matched = matchVoiceCommandRoute(utterance, routes)
      if (!matched) return { matched: false }
      const secrets = await webhookSecrets.read()
      const res = await dispatchVoiceCommand({
        match: matched,
        fetchImpl: (u, init) => fetch(u, init),
        secret: secrets[matched.route.id] ?? ''
      })
      if (!res.ok) return { matched: true, error: res.error }
      return { matched: true, text: res.kind === 'webhook' ? res.responseText : res.argvPreview }
    },
    fuseMeetingSpeakers: (input) => fuseSpeakerIdentity(input),
    extractAxSpeakers: extractActiveSpeakersFromAxTree,
    getStallDiagnostics: () => stallMonitor.getDiagnostics(),
    noteListening(listening: boolean): void {
      smartAutoStop.noteListeningChange(listening)
      detectPoll.sync()
      smartAutoStopPoll.sync()
    },
    noteSpeechActivity(atMs?: number): void {
      smartAutoStop.noteSpeechActivity(atMs)
    },
    async dispose(): Promise<void> {
      unsubscribeSpeech()
      detectPoll.stop()
      smartAutoStopPoll.stop()
      stallMonitor.stop()
      detachPower()
      await Promise.all([
        mcpServer.isRunning() ? mcpServer.stop() : Promise.resolve(),
        phoneServer.getStatus().enabled ? phoneServer.stop() : Promise.resolve()
      ])
    }
  }
}

export function createProductionNextWaveWiring(host: {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent | IpcMainEvent) => void
  requireAuth: () => boolean
  userDataDir: string
  getMainWindow: () => BrowserWindow | null
  isListening: () => boolean
  getSettings: () => Settings
  stopListening?: (reason: AutoStopReason) => void | Promise<void>
  notify?: (title: string, body: string) => void
  getForegroundTitle?: () => string | null
  logWarn?: (msg: string, detail?: unknown) => void
  logError?: (msg: string, detail?: unknown) => void
}): NextWaveRuntime {
  const authorizeSender = ((event: SenderEventLike, opts: { surface: string }) => {
    gateOverlaySender(event, {
      assertMainWindow: (ev) => host.assertMainWindow(ev as unknown as IpcMainInvokeEvent),
      surface: opts.surface
    })
    return { ownerKey: 'local', generation: 0 }
  }) as unknown as AuthorizeSender
  return bootNextWaveRuntime({
    ipcMain: host.ipcMain,
    authorizeSender,
    requireAuth: host.requireAuth,
    userDataDir: host.userDataDir,
    seal: encryptSecret,
    open: decryptSecret,
    getMainWindow: host.getMainWindow,
    importedMeetings: {
      getSettings: host.getSettings,
      saveMeeting,
      enqueueIngest: (file, assertAdmission) => enqueueIngest(file, undefined, assertAdmission),
      accountMark: localMark,
      erased: isErasureFenced
    },
    isListening: host.isListening,
    // A list that cannot be read throws: the local tools then answer "failed", never "no meetings".
    listSavedMeetings: async (day) =>
      meetingsOfDay(day, await listMeetings(), async (files) => {
        const read = await readMeetings(resolveMeetingsFolder(host.getSettings()), files)
        // The count only: no transcript text goes into the digest.
        return read.map((meeting) => (meeting?.text ? spokenWordCount(meeting.text) : undefined))
      }),
    searchMeetings: async (query, limit = 10) => {
      const q = query.trim().toLowerCase()
      const rows = await listMeetings()
      return rows
        .filter((r) =>
          `${r.title} ${(r.topics ?? []).join(' ')} ${(r.participants ?? []).join(' ')}`.toLowerCase().includes(q)
        )
        .slice(0, limit)
    },
    getMeeting: async (id) => {
      const rows = await listMeetings()
      return rows.find((r) => r.file === id) ?? null
    },
    searchBrain: async (query, limit = 10) => {
      const s = host.getSettings()
      const q = query.trim().toLowerCase()
      const [accounts, people, deals] = await Promise.all([
        loadEntitySlugs(s, 'account').catch(() => []),
        loadEntitySlugs(s, 'person').catch(() => []),
        loadEntitySlugs(s, 'deal').catch(() => [])
      ])
      return [
        ...accounts.map((slug) => ({ kind: 'account', slug })),
        ...people.map((slug) => ({ kind: 'person', slug })),
        ...deals.map((slug) => ({ kind: 'deal', slug }))
      ]
        .filter((item) => item.slug.toLowerCase().includes(q))
        .slice(0, limit)
    },
    getPersonBrief: async (name) => {
      const s = host.getSettings()
      const q = name.trim().toLowerCase()
      const slugs = await loadEntitySlugs(s, 'person').catch(() => [])
      const found: PersonEntity[] = []
      for (const slug of q ? slugs : []) {
        const p = await loadPerson(s, slug).catch(() => null)
        if (p && !isUsersEntry(p, s) && p.name.toLowerCase().includes(q)) found.push(p)
      }
      const exact = found.filter((p) => p.name.trim().toLowerCase() === q)
      const matches = exact.length > 0 ? exact : found
      // Several people answer to the name: they are listed, none is picked.
      if (matches.length > 1) return { matches: matches.slice(0, 20).map((p) => ({ name: p.name })) }
      const person = matches[0]
      return person ? { ...person, stance_trail: person.stance_trail.filter((t) => t.said) } : null
    },
    listCommitments: async (status = 'open', limit = 20) => {
      const s = host.getSettings()
      const [peopleSlugs, dealSlugs] = await Promise.all([
        loadEntitySlugs(s, 'person').catch(() => []),
        loadEntitySlugs(s, 'deal').catch(() => [])
      ])
      const out: Array<{ owner: string; text: string; status: string; meeting: string }> = []
      for (const slug of peopleSlugs.slice(0, 30)) {
        const p = await loadPerson(s, slug).catch(() => null)
        if (!p) continue
        for (const c of p.commitments) {
          if (!status || c.status === status)
            out.push({ owner: p.name, text: c.text, status: c.status, meeting: c.meeting })
        }
      }
      for (const slug of dealSlugs.slice(0, 20)) {
        const d = await loadDeal(s, slug).catch(() => null)
        if (!d) continue
        for (const c of d.commitments) {
          if (!status || c.status === status)
            out.push({ owner: d.name, text: c.text, status: c.status, meeting: c.meeting })
        }
      }
      return out.slice(0, limit)
    },
    listDictations: async () => [],
    stopListening: host.stopListening,
    notify: host.notify,
    getForegroundTitle: host.getForegroundTitle,
    logWarn: host.logWarn,
    logError: host.logError
  })
}
