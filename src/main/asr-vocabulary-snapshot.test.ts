import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { collectLocalAsrVocabulary, type AsrVocabularySourceDeps } from './asr-vocabulary-sources'

class FakeChild extends EventEmitter {
  readonly postMessage = vi.fn()
  readonly kill = vi.fn(() => true)
  readonly stderr = new EventEmitter()
  readonly stdout = new EventEmitter()
}

const electron = vi.hoisted(() => ({ app: { isPackaged: false }, utilityProcess: { fork: vi.fn() } }))
const paths = vi.hoisted(() => ({ model: '/tmp/synthetic-parakeet-model' }))
const onDevice = vi.hoisted(() => ({
  requireAuth: vi.fn(() => true),
  getSettings: vi.fn(() => ({ asrEntityBias: true as boolean | undefined, asrCorrections: [] as { to?: string }[] })),
  loadEntityDisplayNames: vi.fn(async () => ({ names: [] as string[] })),
  brainGeneration: vi.fn(() => 0)
}))

vi.mock('electron', () => electron)
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('./auth', () => ({ requireAuth: () => onDevice.requireAuth() }))
vi.mock('./store', () => ({ getSettings: () => onDevice.getSettings() }))
vi.mock('./brain/store', () => ({
  loadEntityDisplayNames: () => onDevice.loadEntityDisplayNames(),
  brainWriteGeneration: () => onDevice.brainGeneration()
}))
vi.mock('./asr-bundled-ensure', () => ({
  ASR_ASSETS_MISSING: 'assets missing',
  PARAKEET_MODEL_NAME: 'parakeet-test',
  ensureParakeetAssets: vi.fn(async () => undefined),
  parakeetFilesReady: vi.fn(() => true),
  resolveParakeetDir: () => paths.model
}))

function speechChunk(length = 16): Float32Array {
  return new Float32Array(length).fill(0.1)
}

async function waitForRequest(child: FakeChild, occurrence = 1): Promise<Record<string, unknown>> {
  return vi.waitFor(() => {
    const found = child.postMessage.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .filter((message) => message.type === 'transcribe')[occurrence - 1]
    expect(found).toBeDefined()
    return found!
  })
}

describe('parakeet vocabulary on the hot path', () => {
  let child: FakeChild

  beforeEach(async () => {
    child = new FakeChild()
    electron.utilityProcess.fork.mockReset().mockReturnValue(child)
    onDevice.requireAuth.mockReset().mockReturnValue(true)
    onDevice.getSettings.mockReset().mockReturnValue({ asrEntityBias: true, asrCorrections: [] })
    onDevice.loadEntityDisplayNames.mockReset().mockResolvedValue({ names: ['Fabrikam'] })
    onDevice.brainGeneration.mockReset().mockReturnValue(0)
    vi.resetModules()
  })

  afterEach(async () => {
    const api = await import('./parakeet')
    const release = api.parakeetRelease()
    child.emit('exit', 0)
    await release.catch(() => undefined)
    const snap = await import('./asr-vocabulary-snapshot').catch(() => null)
    snap?.resetAsrVocabularySnapshotForTests?.()
  })

  it('lists the brain once across two consecutive transcribes and still sends that vocabulary', async () => {
    const api = await import('./parakeet')
    const first = api.parakeetTranscribe(speechChunk())
    const sent1 = await waitForRequest(child, 1)
    child.emit('message', { type: 'result', id: sent1.id, text: 'one' })
    await expect(first).resolves.toBe('one')

    const second = api.parakeetTranscribe(speechChunk())
    const sent2 = await waitForRequest(child, 2)
    child.emit('message', { type: 'result', id: sent2.id, text: 'two' })
    await expect(second).resolves.toBe('two')

    expect(sent1.vocabulary).toEqual(['Fabrikam'])
    expect(sent2.vocabulary).toEqual(['Fabrikam'])
    expect(onDevice.loadEntityDisplayNames).toHaveBeenCalledTimes(1)
  })

  it('omits vocabulary after sign-out and does not list the brain again', async () => {
    const api = await import('./parakeet')
    const first = api.parakeetTranscribe(speechChunk())
    const sent1 = await waitForRequest(child, 1)
    child.emit('message', { type: 'result', id: sent1.id, text: 'one' })
    await expect(first).resolves.toBe('one')
    expect(sent1.vocabulary).toEqual(['Fabrikam'])

    onDevice.requireAuth.mockReturnValue(false)
    const second = api.parakeetTranscribe(speechChunk())
    const sent2 = await waitForRequest(child, 2)
    child.emit('message', { type: 'result', id: sent2.id, text: 'two' })
    await expect(second).resolves.toBe('two')

    expect(sent2.vocabulary).toBeUndefined()
    expect(onDevice.loadEntityDisplayNames).toHaveBeenCalledTimes(1)
  })
})

describe('asr vocabulary snapshot', () => {
  afterEach(async () => {
    vi.useRealTimers()
    const snap = await import('./asr-vocabulary-snapshot').catch(() => null)
    snap?.resetAsrVocabularySnapshotForTests?.()
  })

  it('matches resolveAsrVocabulary, including dedupe order and a 500-name brain cap', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    const names = Array.from({ length: 600 }, (_unused, index) => `Person ${String(index).padStart(4, '0')}`)
    names[12] = 'metis'
    names[20] = 'Métis'
    const source: AsrVocabularySourceDeps = {
      requireAuth: () => true,
      getSettings: () => ({
        asrEntityBias: true,
        asrCorrections: [{ from: 'kontoso', to: 'Contoso' }]
      }),
      readBrainNames: async () => names.slice(0, 500)
    }
    const expected = await collectLocalAsrVocabulary(source)
    snap.installAsrVocabularySnapshot({
      resolve: () => collectLocalAsrVocabulary(source),
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 1,
      dictionaryGeneration: () => 1,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => 'corrections',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(expected)
    expect(expected[0]).toBe('Contoso')
    expect(expected).toContain('Métis')
    expect(expected).not.toContain('metis')
    expect(expected).toContain('Person 0000')
    expect(expected).not.toContain('Person 0500')
    expect(expected.length).toBeLessThanOrEqual(128)
    const store = readModuleSource(__dirname, './brain/store').text
    expect(store).toMatch(/ENTITY_NAMES_CAP = 500/)
    expect(store).toMatch(/names\.size >= ENTITY_NAMES_CAP|slice\(0, ENTITY_NAMES_CAP\)/)
  })

  it('uses a dictionary term added after the snapshot was built', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let terms = ['Alpha']
    let generation = 0
    snap.installAsrVocabularySnapshot({
      resolve: async () => terms.slice(),
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => generation,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Alpha'])
    terms = ['Alpha', 'Northwind']
    generation += 1
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Alpha', 'Northwind'])
  })

  it('returns an empty on-device list immediately when signed out or entity bias is off', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let calls = 0
    let signedIn = true
    let biasOff = false
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        return signedIn && !biasOff ? ['Fabrikam'] : []
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => signedIn,
      entityBiasOff: () => biasOff,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Fabrikam'])
    signedIn = false
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual([])
    signedIn = true
    biasOff = true
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual([])
    expect(calls).toBeGreaterThanOrEqual(1)
  })

  it('never serves the former account its names, not even when the new rebuild fails', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let owner = 'first'
    let fail = false
    const deps = {
      resolve: () => {
        if (fail) throw new Error('unread')
        return ['Fabrikam']
      },
      owner: () => owner,
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 1,
      dictionaryGeneration: () => 1,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '[]',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    }
    snap.installAsrVocabularySnapshot(deps)
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Fabrikam'])

    owner = 'second'
    fail = true

    expect(snap.peekAsrVocabulary()).toBeNull()
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual([])
  })

  it('keeps the previous snapshot when a rebuild fails', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let fail = false
    let generation = 0
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        if (fail) throw new Error('dictionary unread')
        return ['Contoso']
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => generation,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Contoso'])
    fail = true
    generation += 1
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Contoso'])
  })

  it('drops signed-in names when a rebuild fails after sign-out or with entity bias off', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let signedIn = true
    let biasOff = false
    let fail = false
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        if (fail) throw new Error('dictionary unread')
        return ['Fabrikam']
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => signedIn,
      entityBiasOff: () => biasOff,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Fabrikam'])
    signedIn = false
    fail = true
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual([])
    expect(snap.peekAsrVocabulary()).toEqual([])

    signedIn = true
    fail = false
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Fabrikam'])
    biasOff = true
    fail = true
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual([])
    expect(snap.peekAsrVocabulary()).toEqual([])
  })

  it('caps the first build at 300ms and then uses whatever is ready', async () => {
    vi.useFakeTimers()
    const snap = await import('./asr-vocabulary-snapshot')
    let release: (terms: string[]) => void = () => undefined
    snap.installAsrVocabularySnapshot({
      resolve: () =>
        new Promise<string[]>((done) => {
          release = done
        }),
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    const pending = snap.readAsrVocabularyForDecode()
    await vi.advanceTimersByTimeAsync(300)
    await expect(pending).resolves.toEqual([])
    release(['Later'])
    await Promise.resolve()
    await Promise.resolve()
    expect(snap.peekAsrVocabulary()).toEqual(['Later'])
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Later'])
  })

  it('reads again when the stamp changes while a build is in flight', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let generation = 0
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((done) => {
      release = done
    })
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        if (calls === 1) await gate
        return calls === 1 ? ['First'] : ['Second']
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => generation,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    const pending = snap.readAsrVocabularyForDecode()
    await Promise.resolve()
    generation = 1
    release()
    await expect(pending).resolves.toEqual(['Second'])
    expect(calls).toBe(2)
    expect(snap.peekAsrVocabulary()).toEqual(['Second'])
  })

  it('starts a build on dictation key-down before the next decode', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let calls = 0
    let onKey: () => void = () => undefined
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        return ['Keyed']
      },
      now: () => 1_000,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: (listener) => {
        onKey = listener
        return () => undefined
      }
    })
    onKey()
    await vi.waitFor(() => expect(calls).toBe(1))
    expect(snap.peekAsrVocabulary()).toEqual(['Keyed'])
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual(['Keyed'])
    expect(calls).toBe(1)
  })

  it('treats a non-array rebuild as an empty list', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    snap.installAsrVocabularySnapshot({
      resolve: () => ({ bad: true }) as unknown as string[],
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await expect(snap.readAsrVocabularyForDecode()).resolves.toEqual([])
    expect(snap.peekAsrVocabulary()).toEqual([])
  })

  it('coalesces concurrent builds into one read', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((done) => {
      release = done
    })
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        await gate
        return ['Once']
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    const first = snap.readAsrVocabularyForDecode()
    const second = snap.readAsrVocabularyForDecode()
    expect(calls).toBe(1)
    release()
    await expect(Promise.all([first, second])).resolves.toEqual([['Once'], ['Once']])
    expect(calls).toBe(1)
  })

  it('merges per-call terms without another brain read', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    let calls = 0
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        return ['Contoso']
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await snap.readAsrVocabularyForDecode()
    await expect(snap.readAsrVocabularyForDecode(['Northwind'])).resolves.toEqual(['Contoso', 'Northwind'])
    expect(snap.peekAsrVocabulary()).toEqual(['Contoso'])
    expect(calls).toBe(1)
  })

  it('warm read of 1500 entities stays under 1ms and does not list them again', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    const names = Array.from({ length: 1500 }, (_unused, index) => `Entity ${index}`)
    let calls = 0
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        return names
      },
      now: () => 0,
      schedule: () => () => undefined,
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    await snap.readAsrVocabularyForDecode()
    const start = performance.now()
    for (let i = 0; i < 20; i++) snap.peekAsrVocabulary()
    const each = (performance.now() - start) / 20
    expect(each).toBeLessThan(1)
    expect(calls).toBe(1)
    expect(snap.peekAsrVocabulary()?.length).toBeLessThanOrEqual(128)
  })

  it('refreshes at most every 60s while a meeting is active', async () => {
    const snap = await import('./asr-vocabulary-snapshot')
    const scheduled: Array<() => void> = []
    let calls = 0
    snap.installAsrVocabularySnapshot({
      resolve: async () => {
        calls += 1
        return ['Contoso']
      },
      now: () => 0,
      schedule: (run) => {
        scheduled.push(run)
        return () => undefined
      },
      brainGeneration: () => 0,
      dictionaryGeneration: () => 0,
      signedIn: () => true,
      entityBiasOff: () => false,
      correctionsStamp: () => '',
      subscribeDictionary: () => () => undefined,
      subscribeKeyDown: () => () => undefined
    })
    snap.noteMeetingListening(true)
    expect(scheduled).toHaveLength(1)
    scheduled[0]?.()
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(2))
    expect(scheduled).toHaveLength(2)
    snap.noteMeetingListening(false)
  })

  it('does not log vocabulary or open a network connection', () => {
    const { text } = readModuleSource(__dirname, './asr-vocabulary-snapshot')
    expect(text).not.toMatch(/console\.|mainLog|auditLog|fetch\(|import\(/)
    expect(text).toMatch(/60_000/)
  })
})
