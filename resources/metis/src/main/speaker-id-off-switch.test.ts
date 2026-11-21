import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { getSettings, setSettings } from './store'
import { createSpeakerBackfill } from './speaker-backfill'
import { createSpeakerId, type SpeakerId, type SpeakerIdDeps, type SpeakerLabel } from './speaker-id'
import { createImportMeetingWriteAdapters } from './import-meeting-write-adapters'

vi.mock('electron')

const source = ts.createSourceFile(
  'index.ts',
  readFileSync(join(__dirname, 'index.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
const liveSpeakerReceipts = new Map()
const importSpeakerOwners = new Map()
const warnSpeakerFailure = vi.fn()
const sweepMeetingPrints = vi.fn()
const speakerIdPolicyGlobals = { liveSpeakerReceipts, importSpeakerOwners, speakerWiring: { sweepMeetingPrints } }

// The policy and label functions moved out of index.ts into lifecycle/speaker-feed.ts, where they read what index.ts
// hands over through one `feed` object. The tests keep their old globals; this builds that object from them.
const feedSource = ts.createSourceFile(
  'speaker-feed.ts',
  readFileSync(join(__dirname, 'lifecycle', 'speaker-feed.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)

function feedOver(globals: Record<string, any>): Record<string, unknown> {
  return {
    getSettings: globals.getSettings,
    setSettings: globals.setSettings,
    publicSettings: globals.publicSettings,
    speakerId: globals.getSpeakerId,
    existingSpeakerId: () => globals.speakerIdInstance ?? null,
    clearSpeakerOwners: () => {
      globals.liveSpeakerReceipts?.clear()
      globals.importSpeakerOwners?.clear()
    },
    sweepMeetingPrints: () => globals.speakerWiring?.sweepMeetingPrints(),
    warn: globals.warnSpeakerFailure
  }
}

function actualFunction(name: string, globals: Record<string, unknown>): (...args: any[]) => any {
  const isNamed = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) && node.name?.text === name
  const fromFeed = feedSource.statements.find(isNamed)
  const declaration = fromFeed ?? source.statements.find(isNamed)
  expect(declaration, `Actual source function ${name} was not found`).toBeDefined()
  if (!declaration) return () => undefined
  const text = declaration.getText(fromFeed ? feedSource : source).replace(/^export\s+/, '')
  const compiled = ts.transpileModule(`${text}\nglobalThis.result = ${name};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText
  const context = vm.createContext(fromFeed ? { ...globals, feed: feedOver(globals) } : globals)
  vm.runInContext(compiled, context, { timeout: 1_000 })
  return context.result
}

function ipcHandlerCalls(channel: string, callee: string): boolean {
  let found = false
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(source) === 'ipcMain' &&
      node.expression.name.text === 'handle' &&
      node.arguments[0]?.getText(source) === `IPC.${channel}`
    ) {
      const callback = node.arguments[1]
      const inspectCallback = (child: ts.Node): void => {
        if (ts.isCallExpression(child) && child.expression.getText(source) === callee) found = true
        ts.forEachChild(child, inspectCallback)
      }
      if (callback) inspectCallback(callback)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function importDeps(settings: { speakerId: { enabled: boolean } }, speakerId: Record<string, any>) {
  let captured: Record<string, any> | undefined
  const noop = () => undefined
  const beginImportSpeakers = vi.fn(() => true)
  const captureImportSpeakerKey = vi.fn(() => 'import:test')
  const disposeImportSpeakers = vi.fn()
  const applySpeakerIdPolicy = actualFunction('applySpeakerIdPolicy', {
    speakerIdInstance: speakerId,
    ...speakerIdPolicyGlobals
  })
  const speakerIdProcessingEnabled = actualFunction('speakerIdProcessingEnabled', {
    getSettings: () => settings,
    applySpeakerIdPolicy,
    liveSpeakerReceipts,
    importSpeakerOwners
  })
  const finalizeImportSpeakers = vi.fn(() =>
    settings.speakerId.enabled ? new Map([['Speaker 1', 'Speaker 1']]) : null
  )
  actualFunction('initializeImportJobs', {
    importJobs: null,
    randomUUID,
    wireIntelligenceIndexWork: noop,
    ImportJobManager: class {
      constructor(deps: Record<string, any>) {
        captured = deps
      }
    },
    EncryptedImportJobStore: class {},
    createImportMeetingWriteAdapters,
    saveMeeting: async (_settings: unknown, _meeting: unknown, beforeReplace?: () => void) => {
      beforeReplace?.()
      return 'synthetic-import.md'
    },
    updateMeetingRecap: async (
      _settings: unknown,
      _file: string,
      _recap: string,
      _status: unknown,
      beforeReplace?: () => void
    ) => {
      beforeReplace?.()
      return { ok: true }
    },
    getSettings: () => ({ ...settings, asrLanguage: 'auto', asrEngine: 'parakeet', mode: 'meeting' }),
    getSpeakerId: () => speakerId,
    speakerIdProcessingEnabled,
    beginImportSpeakers,
    captureImportSpeakerKey,
    finalizeImportSpeakers,
    disposeImportSpeakers,
    labelThemAudio: actualFunction('labelThemAudio', {
      speakerIdProcessingEnabled,
      getSpeakerId: () => speakerId,
      liveSpeakerReceipts,
      importSpeakerOwners,
      warnSpeakerFailure,
      mainLog: { warn: vi.fn() }
    }),
    resetImportLanguageFollow: noop,
    startImportDecoder: noop,
    parakeetTranscribe: noop,
    whisperImportTranscribe: noop,
    detectImportLanguage: noop,
    ensureParakeetModel: noop,
    resetImportDecoder: noop,
    deleteMeeting: noop,
    enqueueIngest: noop,
    recordMeetingSummarized: noop,
    publishImportJob: noop,
    closeImportDecoder: noop,
    stopWhisperHost: noop,
    listeningActive: false,
    parakeetRelease: noop,
    releaseSpeakerEmbedding: noop,
    runIntelligenceIndex: noop,
    MAX_CONCURRENT_DECODES: 1,
    ensureImportAsrAssets: () => Promise.resolve(),
    resolveLocalSpeechPackPolicy: () => 'offered',
    getAdminLocalSpeechPackPolicy: () => null,
    runImportedRecap: noop,
    mainLog: { warn: noop, error: noop },
    liveSpeakerReceipts,
    importSpeakerOwners,
    warnSpeakerFailure
  })()
  if (!captured) throw new Error('ImportJobManager dependencies were not captured')
  return captured
}

describe('Speaker Intelligence hard off-switch wiring', () => {
  beforeEach(() => {
    liveSpeakerReceipts.clear()
    importSpeakerOwners.clear()
    warnSpeakerFailure.mockReset()
  })

  it('disabled import decode, labeling, and finalization perform no speaker work', async () => {
    const settings = { speakerId: { enabled: false } }
    const speakerId = {
      discardSession: vi.fn(),
      resetSession: vi.fn(),
      labelSessionWindow: vi.fn(async () => ({ name: 'Speaker 1' })),
      finalizeSessionByKey: vi.fn(() => new Map([['Speaker 1', 'Speaker 1']]))
    }
    const deps = importDeps(settings, speakerId)

    await deps.decode({ jobId: 'disabled-import' })
    const attempt = { jobId: 'disabled-import', attemptId: 1 }
    const label = await deps.speakerFor(Float32Array.from([0.1]), attempt)
    const finalized = deps.finalizeSpeakers(attempt)

    expect(speakerId.resetSession).not.toHaveBeenCalled()
    expect(speakerId.labelSessionWindow).not.toHaveBeenCalled()
    expect(speakerId.finalizeSessionByKey).not.toHaveBeenCalled()
    expect(label).toBeNull()
    expect(finalized).toBeNull()
  })

  it('a settings disable transition invalidates pending speaker continuations without creating an instance', () => {
    const discardSession = vi.fn()
    const applyExisting = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: { discardSession },
      ...speakerIdPolicyGlobals
    })
    const applyAbsent = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: null,
      ...speakerIdPolicyGlobals
    })

    expect(applyExisting(false)).toBe(false)
    expect(discardSession).toHaveBeenCalledTimes(1)
    expect(applyAbsent(false)).toBe(false)
  })

  it('every policy application sweeps the voice data kept from recent meetings', () => {
    const apply = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: { discardSession: vi.fn() },
      ...speakerIdPolicyGlobals
    })
    sweepMeetingPrints.mockClear()
    apply(true)
    apply(false)
    expect(sweepMeetingPrints).toHaveBeenCalledTimes(2)
  })

  it('a live label that completes after the setting turns off is not returned', async () => {
    const settings = { speakerId: { enabled: true } }
    let resolve!: (value: { name: string }) => void
    const speakerId = {
      discardSession: vi.fn(),
      labelSessionWindow: vi.fn(
        () =>
          new Promise((done) => {
            resolve = done
          })
      )
    }
    const applySpeakerIdPolicy = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: speakerId,
      ...speakerIdPolicyGlobals
    })
    const speakerIdProcessingEnabled = actualFunction('speakerIdProcessingEnabled', {
      getSettings: () => settings,
      applySpeakerIdPolicy
    })
    const label = actualFunction('labelThemAudio', {
      speakerIdProcessingEnabled,
      getSpeakerId: () => speakerId,
      warnSpeakerFailure,
      liveSpeakerReceipts,
      importSpeakerOwners,
      mainLog: { warn: vi.fn() }
    })

    const pending = label(Float32Array.from([0.1]), 'live:1', 'live')
    settings.speakerId.enabled = false
    applySpeakerIdPolicy(false)
    resolve({ name: 'Speaker 1' })

    await expect(pending).resolves.toBeNull()
    expect(speakerId.discardSession).toHaveBeenCalled()
  })

  it('disabled live operator observation performs no speaker extraction', async () => {
    const settings = { speakerId: { enabled: false } }
    const speakerId = { discardSession: vi.fn(), labelSessionMicWindow: vi.fn() }
    const applySpeakerIdPolicy = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: speakerId,
      ...speakerIdPolicyGlobals
    })
    const speakerIdProcessingEnabled = actualFunction('speakerIdProcessingEnabled', {
      getSettings: () => settings,
      applySpeakerIdPolicy
    })
    const observe = actualFunction('labelMicAudio', {
      speakerIdProcessingEnabled,
      getSpeakerId: () => speakerId,
      liveSpeakerReceipts,
      importSpeakerOwners,
      warnSpeakerFailure,
      mainLog: { warn: vi.fn() }
    })

    await observe(Float32Array.from([0.1]))

    expect(speakerId.labelSessionMicWindow).not.toHaveBeenCalled()
  })

  it('speaker-feed extraction keeps the off-switch revocation behaviour', async () => {
    const feed = await import('./lifecycle/speaker-feed')
    const settings = { speakerId: { enabled: true } }
    const speakerId = {
      discardSession: vi.fn(),
      labelSessionWindow: vi.fn(async () => ({ name: 'Speaker 1' })),
      labelSessionMicWindow: vi.fn(async () => ({ name: 'Speaker 2' }))
    }
    const sweep = vi.fn()
    feed.configureSpeakerFeed({
      getSettings: () => settings,
      setSettings: vi.fn() as never,
      publicSettings: vi.fn() as never,
      speakerId: () => speakerId as unknown as SpeakerId,
      existingSpeakerId: () => speakerId as unknown as SpeakerId,
      clearSpeakerOwners: vi.fn(),
      sweepMeetingPrints: sweep,
      warn: vi.fn(),
      ownerLabel: () => 'You'
    })
    const samples = Float32Array.from([0.1])
    await expect(feed.labelThemAudio(samples, 'live:1', 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    await expect(feed.labelMicAudio(samples, 'live:1')).resolves.toMatchObject({ name: 'Speaker 2' })
    settings.speakerId.enabled = false
    await expect(feed.labelThemAudio(samples, 'live:1', 'live')).resolves.toBeNull()
    await expect(feed.labelMicAudio(samples, 'live:1')).resolves.toBeNull()
    expect(speakerId.labelSessionWindow).toHaveBeenCalledTimes(1)
    expect(speakerId.labelSessionMicWindow).toHaveBeenCalledTimes(1)
    expect(speakerId.discardSession).toHaveBeenCalled()
    expect(sweep).toHaveBeenCalled()
  })

  it('a mic label that carries an owner change reaches the renderer as a relabel with the owner name', async () => {
    const feed = await import('./lifecycle/speaker-feed')
    const speakerId = {
      labelSessionMicWindow: vi.fn(async () => ({
        name: '',
        source: 'cluster',
        similarity: 1,
        confidence: 'high',
        speechMs: 5000,
        ownerChange: { toOwner: 'Speaker 1', former: 'Speaker 2' }
      }))
    }
    feed.configureSpeakerFeed({
      getSettings: () => ({ speakerId: { enabled: true } }),
      setSettings: vi.fn() as never,
      publicSettings: vi.fn() as never,
      speakerId: () => speakerId as unknown as SpeakerId,
      existingSpeakerId: () => null,
      clearSpeakerOwners: vi.fn(),
      sweepMeetingPrints: vi.fn(),
      warn: vi.fn(),
      ownerLabel: () => 'Tony Ray'
    })
    const label = await feed.labelMicAudio(Float32Array.from([0.1]), 'live:1')
    expect(label?.relabel).toEqual({ 'Speaker 1': 'Tony Ray', '': 'Speaker 2', 'Tony Ray': 'Speaker 2' })
  })

  it('disabled backfill preserves transcript naming but performs no enrollment', async () => {
    const lines = [{ t: 1_000, text: 'Synthetic transcript text', name: 'Speaker 1', speaker: 'them' as const }]
    const settings = { speakerId: { enabled: false } }
    const updateMeetingTranscript = vi.fn(async (..._args: unknown[]) => ({ ok: true }))
    const speakerId = { discardSession: vi.fn(), autoEnrollFromLabeledWindows: vi.fn(() => 1) }
    const applySpeakerIdPolicy = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: speakerId,
      ...speakerIdPolicyGlobals
    })
    const speakerIdProcessingEnabled = actualFunction('speakerIdProcessingEnabled', {
      getSettings: () => settings,
      applySpeakerIdPolicy
    })
    const backfill = createSpeakerBackfill({
      requireAuth: () => true,
      getSettings: () => settings as never,
      speakerEnabled: speakerIdProcessingEnabled,
      safeMeetingBasename: (file) => file,
      recallRead: async () => ({ ok: true, lines, startedAt: 1_000 }),
      fetchTeamsTranscript: async () => ({ entries: [{ name: 'Resolved person', text: lines[0].text, tSec: 1 }] }),
      operatorName: () => 'Synthetic operator',
      speakerId: () => speakerId as unknown as SpeakerId,
      existingSpeakerId: () => speakerId as unknown as SpeakerId,
      audit: vi.fn(),
      // Like the real lane: the transform runs on the lines read at write time and its result is what is written.
      updateTranscript: async (settingsArg, file, transform) => {
        const next = transform(lines)
        return next ? updateMeetingTranscript(settingsArg, file, next) : { ok: true }
      },
      meetingPath: (_settings, file) => join('/unused', file),
      enqueueIngest: async () => undefined,
      warn: vi.fn(),
      logFailure: vi.fn()
    })

    await expect(backfill('synthetic.md')).resolves.toEqual({ ok: true, named: 1 })
    expect(speakerId.autoEnrollFromLabeledWindows).not.toHaveBeenCalled()
    expect(updateMeetingTranscript).toHaveBeenCalledWith(settings, 'synthetic.md', [
      { ...lines[0], name: 'Resolved person' }
    ])
  })

  it('speaker backfill re-ingests that meeting only and never asks for a whole-brain rebuild (Q04b)', async () => {
    const lines = [{ t: 1_000, text: 'Synthetic transcript text', name: 'Speaker 1', speaker: 'them' as const }]
    const settings = { speakerId: { enabled: false } }
    const enqueueIngest = vi.fn(async () => undefined)
    const speakerId = { discardSession: vi.fn(), autoEnrollFromLabeledWindows: vi.fn(() => 1) }
    const applySpeakerIdPolicy = actualFunction('applySpeakerIdPolicy', {
      speakerIdInstance: speakerId,
      ...speakerIdPolicyGlobals
    })
    const speakerIdProcessingEnabled = actualFunction('speakerIdProcessingEnabled', {
      getSettings: () => settings,
      applySpeakerIdPolicy
    })
    const backfill = createSpeakerBackfill({
      requireAuth: () => true,
      getSettings: () => settings as never,
      speakerEnabled: speakerIdProcessingEnabled,
      safeMeetingBasename: (file) => file,
      recallRead: async () => ({ ok: true, lines, startedAt: 1_000 }),
      fetchTeamsTranscript: async () => ({ entries: [{ name: 'Resolved person', text: lines[0].text, tSec: 1 }] }),
      operatorName: () => 'Synthetic operator',
      speakerId: () => speakerId as unknown as SpeakerId,
      existingSpeakerId: () => speakerId as unknown as SpeakerId,
      audit: vi.fn(),
      updateTranscript: async (_settings, _file, transform) => (transform(lines), { ok: true }),
      meetingPath: (_settings, file) => join('/unused', file),
      enqueueIngest,
      warn: vi.fn(),
      logFailure: vi.fn()
    })

    await backfill('synthetic.md')

    expect(enqueueIngest).toHaveBeenCalledTimes(1)
    expect(enqueueIngest).toHaveBeenCalledWith(join('/unused', 'synthetic.md'), { force: true, reingest: true })
  })

  it('settings persistence and managed settings reads both apply the saved speaker policy', () => {
    const applySpeakerIdPolicy = vi.fn((enabled: boolean) => enabled)
    const setSettings = vi.fn(() => ({ speakerId: { enabled: false }, onboardingDone: true }))
    const publicSettings = vi.fn(() => ({ speakerId: { enabled: false }, onboardingDone: true }))
    const save = actualFunction('setSettingsWithSpeakerPolicy', { setSettings, applySpeakerIdPolicy })
    const read = actualFunction('publicSettingsWithSpeakerPolicy', { publicSettings, applySpeakerIdPolicy })

    expect(save({ speakerId: { enabled: false } }).speakerId.enabled).toBe(false)
    expect(read().speakerId.enabled).toBe(false)
    expect(applySpeakerIdPolicy).toHaveBeenCalledTimes(2)
    expect(applySpeakerIdPolicy).toHaveBeenNthCalledWith(1, false)
    expect(applySpeakerIdPolicy).toHaveBeenNthCalledWith(2, false)
  })

  it('the settings handlers use the policy-aware persistence and managed-read boundaries', () => {
    expect(ipcHandlerCalls('settingsSet', 'setSettingsWithSpeakerPolicy')).toBe(true)
    expect(ipcHandlerCalls('settingsGet', 'publicSettingsWithSpeakerPolicy')).toBe(true)
  })
})

describe('Owner voice consent wiring', () => {
  const OPERATOR_VOICE = 4
  let userData: string
  // Voiceprints are sealed at rest (SEC-M5): the store is voiceprints.bin, and no clear voiceprints.json is ever written.
  const voiceprints = (): string => join(userData, 'voiceprints.bin')
  const clearVoiceprints = (): string => join(userData, 'voiceprints.json')
  const windowFor = (axis: number): Float32Array => Float32Array.from([axis])
  const voice = (axis: number): Float32Array => {
    const embedding = new Float32Array(8)
    embedding[axis] = 1
    embedding[7] = 0.1
    return embedding
  }

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'metis-voiceprints-'))
    vi.mocked(app.getPath).mockReturnValue(userData)
  })
  afterEach(() => rmSync(userData, { recursive: true, force: true }))

  /** index.ts's own lazy singleton over the real settings and voiceprint stores; only the native embedding is
   *  replaced. Each call models a new app process. */
  function startApp(): SpeakerId {
    const getSpeakerId = actualFunction('getSpeakerId', {
      speakerIdInstance: null,
      getSettings,
      // The policy gates index.ts takes from the wiring module, over the same real settings.
      speakerPolicyGates: () => ({
        ownerVoiceConsented: () => getSettings().speakerId.ownerVoice.consent === 'granted',
        voiceMemoryOn: () => getSettings().speakerId.voiceMemory
      }),
      createSpeakerId: (deps: SpeakerIdDeps = {}) =>
        createSpeakerId({
          ...deps,
          modelSha: async () => 'a'.repeat(64),
          createExtractor: () => ({ compute: async (samples: Float32Array) => voice(samples[0]) })
        })
    })
    return getSpeakerId()
  }

  /** One live meeting as index.ts drives it: mic and THEM windows, the post-save snapshot, then the Teams-VTT
   *  backfill naming "Speaker 1". */
  async function holdMeeting(
    id: SpeakerId,
    key: string,
    theirVoice: number,
    theirName: string
  ): Promise<{ label: SpeakerLabel | null; enrolled: number }> {
    expect(id.createSession(key)).toBe(true)
    let label: SpeakerLabel | null = null
    for (let i = 0; i < 3; i++) {
      await id.labelSessionMicWindow(key, windowFor(OPERATOR_VOICE), 'live')
      label = await id.labelSessionWindow(key, windowFor(theirVoice), 'live')
    }
    const snapshot = id.snapshotSession(key)
    if (!snapshot) throw new Error(`no enrollment snapshot for ${key}`)
    return { label, enrolled: id.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 1', name: theirName }]) }
  }

  it('a fresh install (nothing on disk) labels a whole meeting but writes no voiceprint', async () => {
    const meeting = await holdMeeting(startApp(), 'live:1', 2, 'Jane Doe')
    expect(meeting.label).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(meeting.enrolled).toBe(0)
    expect(existsSync(voiceprints())).toBe(false)
  })

  const speakerId = (consent: 'none' | 'granted' | 'revoked', at: number | null) => ({
    enabled: true,
    saveVoiceprints: false,
    voiceMemory: false,
    ownerVoice: { consent, at, textVersion: at === null ? null : '2026-11-19.1' }
  })

  it('after the owner consents, the next process recognises the owner and still names nobody else', async () => {
    setSettings({ speakerId: speakerId('granted', 1_700_000_000_000) })
    expect((await holdMeeting(startApp(), 'live:1', 2, 'Jane Doe')).enrolled).toBe(0)

    const restarted = startApp()
    expect(restarted.createSession('live:2')).toBe(true)
    await expect(restarted.labelSessionWindow('live:2', windowFor(OPERATOR_VOICE), 'live')).resolves.toMatchObject({
      echo: true,
      isOwner: true
    })
    await expect(restarted.labelSessionWindow('live:2', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Speaker 1',
      source: 'cluster'
    })
  })

  it('withdrawing consent stops the next write and keeps what was saved', async () => {
    setSettings({ speakerId: speakerId('granted', 1_700_000_000_000) })
    const id = startApp()
    await holdMeeting(id, 'live:1', 2, 'Jane Doe')
    expect(existsSync(voiceprints())).toBe(true)
    const saved = readFileSync(voiceprints())

    setSettings({ speakerId: speakerId('revoked', 1_700_000_100_000) })
    expect((await holdMeeting(id, 'live:2', 5, 'Bob Smith')).enrolled).toBe(0)
    expect(readFileSync(voiceprints())).toEqual(saved)
    expect(existsSync(clearVoiceprints())).toBe(false)
  })
})
